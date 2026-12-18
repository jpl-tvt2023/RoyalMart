const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../app');
const { db } = require('./helpers/db');
const { STATE_CTES } = require('../src/services/stockCount.service');

// Daily stock counts (migrations 102, 103): the station's scans and the
// portal's reports. The rules under test:
//   THE COUNT IS THE IST DAY. No start, no close -- the day's first scan
//   creates its count, every scan that day joins it (evening deliveries too),
//   and midnight finishes it. Every day with a scan is a full count.
//   Day 1 is the baseline. A pack seen before and missing from a finished day
//   is Out at once. One that comes back is a missed scan (Admin/Owner only),
//   and the earlier day's Out total corrects itself. A sticker never counted
//   is never Out. An entry has no floor (106): a pack has no location until its
//   first scan, then is on the floor of its latest day's scan -- nothing is
//   flagged. ONE SCAN PER PACK PER DAY: the first stands, later ones that day
//   are rejected on any floor. A pack scanned today is In Stock at once, and
//   Out figures move only when a day finishes.
// Messages are asserted verbatim where src/utils/barcodeStation.js mirrors them.
//
// Days pass through nextDay(), which moves every count back one day -- today's
// becomes yesterday's, finished. One scenario, built up in order: the describe
// blocks below run top to bottom against the same counts.

let adminToken;
let employeeToken;
let stationToken;
let uidCounter = 0;
const uid = () => `${Date.now()}-${uidCounter++}`;

const PIN = '5731';
const OP = 'Suresh';
const fx = {};
const counts = {};

const asAdmin = (r) => r.set('Authorization', `Bearer ${adminToken}`);
const asEmployee = (r) => r.set('Authorization', `Bearer ${employeeToken}`);
const asStation = (r) => r.set('Authorization', `Bearer ${stationToken}`);

const scan = (floorId, keys, operator = OP) => asStation(request(app).post('/api/station/counts/today/scans'))
  .send({ operator, floor_id: floorId, keys: keys.map(String) });
const today = () => asStation(request(app).get('/api/station/counts/today'));
const stock = (path, as = asAdmin) => as(request(app).get(`/api/stock${path}`));

const insertId = async (sql, args) => Number((await db.execute({ sql, args })).rows[0].id);

// Midnight: every count moves back one day, so today's is finished. Two steps,
// so UNIQUE (count_date) never collides halfway through the UPDATE.
async function nextDay() {
  await db.execute("UPDATE stock_counts SET count_date = date(count_date, '-1000 days')");
  await db.execute("UPDATE stock_counts SET count_date = date(count_date, '+999 days')");
}

async function cleanStock() {
  await db.execute('DELETE FROM stock_count_scans');
  await db.execute('DELETE FROM stock_counts');
  await db.execute('DELETE FROM label_keys');
  await db.execute('DELETE FROM label_batches');
}

// A generated batch through the station API; returns its keys in label order.
// No floor: a pack gets its location from its first scan.
async function batchWithKeys({ articleId, packSize, labels }) {
  const draft = await asStation(request(app).post('/api/station/batches')).send({
    outbound_vendor_id: fx.vendorId, article_id: articleId, pack_size: packSize,
    label_count: labels, operator: OP,
  });
  expect(draft.status).toBe(201);
  const gen = await asStation(request(app).post(`/api/station/batches/${draft.body.id}/generate`)).send({ operator: OP });
  expect(gen.status).toBe(200);
  const { rows } = await db.execute({
    sql: 'SELECT label_key FROM label_keys WHERE batch_id = ? ORDER BY label_no',
    args: [draft.body.id],
  });
  return rows.map((r) => String(r.label_key));
}

// The station's progress must match the full state rules. Since 2026-12-18
// progressOf reads only the last finished day's scans and today's (In Stock on
// the last finished day = scanned on it) instead of walking every sighting
// through STATE_CTES. This runs the STATE_CTES form it replaced and compares
// the expected / found figures per floor and per article. Returns the progress.
async function expectProgressMatchesStateRules() {
  const res = await today();
  expect(res.status).toBe(200);
  const p = res.body.progress;
  const { rows } = await db.execute({
    sql: `WITH ${STATE_CTES},
            kf AS (SELECT s.label_key, MAX(c.seq) AS last_fin
                     FROM stock_count_scans s JOIN cc c ON c.id = s.count_id GROUP BY s.label_key),
            cur AS (SELECT label_key FROM stock_count_scans WHERE count_id = ?),
            exp AS (SELECT st.article_id, st.seen_floor_id AS floor_id, (cur.label_key IS NOT NULL) AS found
                      FROM kstate st
                      LEFT JOIN kf ON kf.label_key = st.label_key
                      LEFT JOIN cur ON cur.label_key = st.label_key
                     WHERE kf.last_fin = (SELECT seq FROM latest))
          SELECT 'floor' AS dim, floor_id AS id, COUNT(*) AS expected, SUM(found) AS found FROM exp GROUP BY floor_id
          UNION ALL
          SELECT 'article', article_id, COUNT(*), SUM(found) FROM exp GROUP BY article_id`,
    args: [res.body.count ? res.body.count.id : 0],
  });
  const byId = (a, b) => a[0] - b[0];
  const rule = (dim) => rows.filter((r) => r.dim === dim)
    .map((r) => [Number(r.id), Number(r.expected), Number(r.found)]).sort(byId);
  // A floor with only today's scans and nothing expected has no rule row.
  expect(p.by_floor.filter((f) => f.expected > 0).map((f) => [f.floor_id, f.expected, f.found]).sort(byId))
    .toEqual(rule('floor'));
  expect(p.by_article.map((a) => [a.article_id, a.expected, a.found]).sort(byId)).toEqual(rule('article'));
  return p;
}

const summaryRow = (body, articleId, floorId) => body.rows.find((r) => r.article_id === articleId && r.floor_id === floorId);
const countRow = (body, id) => body.rows.find((r) => r.id === id);

beforeAll(async () => {
  const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin' });
  adminToken = login.body.accessToken;
  fx.adminId = Number(login.body.user.id);

  const empUser = `sc-emp-${uid()}`;
  fx.employeeId = await insertId(
    'INSERT INTO users (name, username, email, password_hash, is_first_login) VALUES (?, ?, ?, ?, 0) RETURNING id',
    ['SC Employee', empUser, `${empUser}@x.com`, bcrypt.hashSync('Employee#Pass1', 4)],
  );
  await db.execute({ sql: "INSERT INTO user_roles (user_id, role) VALUES (?, 'Employee')", args: [fx.employeeId] });
  employeeToken = (await request(app).post('/api/auth/login').send({ username: empUser, password: 'Employee#Pass1' })).body.accessToken;

  const tag = uid();
  fx.tag = tag;
  fx.boxName = `SC Box ${tag}`;
  fx.cartonName = `Corrugated SC ${tag}`;
  fx.boxId = await insertId(
    "INSERT INTO packaging_raw_materials (category, item_name, variant, unit_metric) VALUES ('Packaging', ?, '', 'pcs') RETURNING id",
    [fx.boxName],
  );
  fx.cartonId = await insertId(
    "INSERT INTO packaging_raw_materials (category, item_name, variant, unit_metric) VALUES ('Packaging', ?, '', 'pcs') RETURNING id",
    [fx.cartonName],
  );
  fx.vendorId = await insertId('INSERT INTO outbound_vendors (name) VALUES (?) RETURNING id', [`SC Vendor ${tag}`]);
  for (const item of [fx.boxName, fx.cartonName]) {
    await db.execute({
      sql: "INSERT INTO outbound_vendor_articles (vendor_id, category, item_name, variant) VALUES (?, 'Packaging', ?, NULL)",
      args: [fx.vendorId, item],
    });
  }
  fx.floor1Name = `SC Ground ${tag}`;
  fx.floor2Name = `SC First ${tag}`;
  fx.floor1 = await insertId('INSERT INTO floors (name) VALUES (?) RETURNING id', [fx.floor1Name]);
  fx.floor2 = await insertId('INSERT INTO floors (name) VALUES (?) RETURNING id', [fx.floor2Name]);
  fx.shutFloor = await insertId('INSERT INTO floors (name, is_active) VALUES (?, 0) RETURNING id', [`SC Shut ${tag}`]);

  await cleanStock();
  await db.execute(`UPDATE barcode_station_settings SET pin_hash = NULL, pin_version = 0, failed_attempts = 0, locked_until = NULL WHERE id = 1`);
  const pinRes = await asAdmin(request(app).put('/api/configurations/barcode-station')).send({ pin: PIN });
  expect(pinRes.status).toBe(200);
  stationToken = (await request(app).post('/api/station/session').send({ pin: PIN })).body.token;
  expect(stationToken).toBeTruthy();

  fx.today = (await db.execute("SELECT date('now', '+5 hours', '+30 minutes') AS d")).rows[0].d;

  // Boxes: 3 packs of 100. Cartons: 2 packs of 10. Nowhere until scanned.
  fx.box = await batchWithKeys({ articleId: fx.boxId, packSize: 100, labels: 3 });
  fx.carton = await batchWithKeys({ articleId: fx.cartonId, packSize: 10, labels: 2 });

  // A key no sticker has.
  let k = 99999999;
  for (;;) {
    const { rows } = await db.execute({ sql: 'SELECT 1 FROM label_keys WHERE label_key = ?', args: [k] });
    if (!rows.length) break;
    k -= 1;
  }
  fx.unknownKey = String(k);
});

afterAll(async () => {
  await cleanStock();
  await db.execute("DELETE FROM audit_logs WHERE entity_type = 'stock_count'");
  await db.execute(`UPDATE barcode_station_settings SET pin_hash = NULL, pin_version = 0, failed_attempts = 0, locked_until = NULL WHERE id = 1`);
  if (fx.poId) {
    await db.execute({ sql: 'DELETE FROM marketplace_po_lines WHERE po_id = ?', args: [fx.poId] });
    await db.execute({ sql: 'DELETE FROM marketplace_pos WHERE po_id = ?', args: [fx.poId] });
  }
  if (fx.productId) {
    await db.execute({ sql: 'DELETE FROM product_packaging_requirements WHERE product_id = ?', args: [fx.productId] });
    await db.execute({ sql: 'DELETE FROM product_barcode_requirements WHERE product_id = ?', args: [fx.productId] });
    await db.execute({ sql: 'DELETE FROM product_vendor_codes WHERE product_id = ?', args: [fx.productId] });
    await db.execute({ sql: 'DELETE FROM products WHERE id = ?', args: [fx.productId] });
  }
  await db.execute({ sql: 'DELETE FROM outbound_vendor_articles WHERE vendor_id = ?', args: [fx.vendorId] });
  await db.execute({ sql: 'DELETE FROM outbound_vendors WHERE id = ?', args: [fx.vendorId] });
  await db.execute({ sql: 'DELETE FROM packaging_raw_materials WHERE id IN (?, ?)', args: [fx.boxId, fx.cartonId] });
  await db.execute("DELETE FROM floors WHERE name LIKE 'SC %'");
  await db.execute({ sql: 'DELETE FROM user_roles WHERE user_id = ?', args: [fx.employeeId] });
  await db.execute({ sql: 'DELETE FROM users WHERE id = ?', args: [fx.employeeId] });
});

describe('Stock counts — schema', () => {
  test('one count per day, and count_date is a YYYY-MM-DD day', async () => {
    await db.execute("INSERT INTO stock_counts (count_date, started_by) VALUES ('2001-01-01', 'x')");
    await expect(db.execute("INSERT INTO stock_counts (count_date, started_by) VALUES ('2001-01-01', 'y')")).rejects.toThrow(/UNIQUE/i);
    await expect(db.execute("INSERT INTO stock_counts (count_date, started_by) VALUES ('1 Jan 2001', 'y')")).rejects.toThrow(/CHECK/i);
    await db.execute('DELETE FROM stock_counts');
  });

  test('there is no start, close or reopen any more', async () => {
    expect((await asStation(request(app).post('/api/station/counts')).send({ operator: OP })).status).toBe(404);
    expect((await asStation(request(app).post('/api/station/counts/1/close')).send({ operator: OP })).status).toBe(404);
    expect((await asAdmin(request(app).post('/api/stock/counts/1/reopen'))).status).toBe(404);
  });
});

describe('Stock counts — day 1 (the baseline)', () => {
  test('needs a station token', async () => {
    expect((await request(app).get('/api/station/counts/today')).status).toBe(401);
    expect((await request(app).post('/api/station/counts/today/scans').send({})).status).toBe(401);
  });

  test("before the day's first scan there is no count, and nothing is expected yet", async () => {
    const res = await today();
    expect(res.status).toBe(200);
    expect(res.body.today).toBe(fx.today);
    expect(res.body.count).toBeNull();
    expect(res.body.last_finished).toBeNull();
    // Five stickers exist, but none has been scanned: a sticker counts only
    // from its first scan, so nothing is expected.
    expect(res.body.progress).toMatchObject({ scanned: 0, by_operator: [], expected: 0, found: 0, to_go: 0 });
    expect(res.body.progress.by_floor).toEqual([]);
    expect(res.body.progress.by_article).toEqual([]);
  });

  test('scan validation, in field order, with the mirrored messages', async () => {
    const send = (body) => asStation(request(app).post('/api/station/counts/today/scans')).send({ operator: OP, ...body });
    expect((await send({ keys: [fx.box[0]] })).body.message).toBe('Floor is required');
    expect((await send({ floor_id: fx.floor1, keys: [] })).body.message).toBe('Scan at least one key');
    expect((await send({ floor_id: fx.floor1, keys: ['1234'] })).body.message).toBe('Every key must be 8 digits');
    expect((await send({ floor_id: fx.floor1, keys: Array(201).fill(fx.box[0]) })).body.message).toBe('Send at most 200 keys at a time');
    expect((await send({ floor_id: fx.shutFloor, keys: [fx.box[0]] })).body.message).toMatch(/no longer active/);
    const noOp = await asStation(request(app).post('/api/station/counts/today/scans')).send({ floor_id: fx.floor1, keys: [fx.box[0]] });
    expect(noOp.body.message).toBe('Operator name is required');
  });

  test('a batch of only unknown keys starts no count (an empty day would mark everything Out)', async () => {
    const res = await scan(fx.floor1, [fx.unknownKey]);
    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([{ key: fx.unknownKey, status: 'unknown' }]);
    expect(res.body.count).toBeNull();
    expect((await db.execute('SELECT COUNT(*) AS n FROM stock_counts')).rows[0].n).toBe(0);
  });

  test("the day's first scan creates today's count: counted, already counted, unknown", async () => {
    // box 0 twice in one batch (deduped), box 1, an unknown key, and a carton,
    // all on floor 1.
    const res = await scan(fx.floor1, [fx.box[0], fx.box[0], fx.box[1], fx.unknownKey, fx.carton[0]]);
    expect(res.status).toBe(200);
    expect(res.body.count).toMatchObject({ count_date: fx.today, started_by: OP });
    counts.c1 = res.body.count.id;
    expect(res.body.results.map((r) => [r.key, r.status])).toEqual([
      [fx.box[0], 'counted'],
      [fx.box[1], 'counted'],
      [fx.unknownKey, 'unknown'],
      [fx.carton[0], 'counted'],
    ]);
    // Never scanned before: no floor to have moved from.
    for (const i of [0, 1, 3]) expect(res.body.results[i].moved_from).toBeNull();
    expect(res.body.results[3].pack).not.toHaveProperty('sticker_floor_id');
    expect(JSON.stringify(res.body)).not.toMatch(/floor_mismatch/);
    expect(res.body.results[0].pack).toMatchObject({ pack_size: 100, item_name: fx.boxName, label_no: 1, label_count: 3 });
    expect(res.body.scanned).toBe(3);
    // Each counted pack says when, and by whom: this scan, by this operator.
    for (const i of [0, 1, 3]) {
      expect(res.body.results[i]).toMatchObject({ scanned_by: OP, scanned_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/) });
    }
    expect(res.body.results[2]).not.toHaveProperty('scanned_by');

    // Re-sent (a retry after the Wi-Fi dropped): nothing counts twice, and it
    // lands on the same day's count.
    const again = await scan(fx.floor1, [fx.box[0], fx.box[1]]);
    expect(again.body.count.id).toBe(counts.c1);
    expect(again.body.results.map((r) => [r.status, r.counted_on])).toEqual([
      ['already_counted', fx.floor1Name], ['already_counted', fx.floor1Name],
    ]);
    expect(again.body.scanned).toBe(3);

    const audit = await db.execute({
      sql: "SELECT action_type FROM audit_logs WHERE entity_type = 'stock_count' AND entity_id = ? ORDER BY id",
      args: [counts.c1],
    });
    expect(audit.rows.map((r) => r.action_type)).toEqual(['STOCK_COUNT_START']);
  });

  test('one scan per pack per day: a later scan on another floor is rejected, the first stands', async () => {
    const first = await db.execute({
      sql: 'SELECT scanned_at FROM stock_count_scans WHERE count_id = ? AND label_key = ?',
      args: [counts.c1, Number(fx.carton[0])],
    });
    // Someone else scans it again: told who got there first, and when.
    const away = await scan(fx.floor2, [fx.carton[0]], 'Ganesh');
    expect(away.body.results).toEqual([
      expect.objectContaining({
        key: fx.carton[0], status: 'already_counted', counted_on: fx.floor1Name,
        scanned_by: OP, scanned_at: first.rows[0].scanned_at,
      }),
    ]);
    expect(away.body.scanned).toBe(3);
    const row = await db.execute({
      sql: 'SELECT floor_id, scanned_by FROM stock_count_scans WHERE count_id = ? AND label_key = ?',
      args: [counts.c1, Number(fx.carton[0])],
    });
    expect(Number(row.rows[0].floor_id)).toBe(fx.floor1);
    const sum = (await stock('/summary')).body;
    expect(summaryRow(sum, fx.cartonId, fx.floor1)).toMatchObject({ in_stock_packs: 1 });
    expect(summaryRow(sum, fx.cartonId, fx.floor2)).toBeUndefined();
    expect((await stock('/counts')).body.rows.find((c) => c.id === counts.c1)).toMatchObject({ found: 3, new_packs: 3 });
  });

  test('progress on Day 1: first-ever scans are counted, not expected', async () => {
    const res = await today();
    expect(res.body.count.id).toBe(counts.c1);
    const p = res.body.progress;
    // Expected = in stock on the last finished day, and there is none yet.
    // Box 2 and carton 1, never scanned, are in no figure and have no row.
    expect(p).toMatchObject({ scanned: 3, expected: 0, found: 0, to_go: 0 });
    // Everyone's scans add up to the day's total.
    expect(p.by_operator).toEqual([{ operator: OP, scanned: 3 }]);
    expect(p.by_floor).toEqual([
      { floor_id: fx.floor1, floor_name: fx.floor1Name, expected: 0, found: 0, scanned_here: 3, to_go: 0 },
    ]);
    expect(p.by_floor.find((f) => f.floor_id === null)).toBeUndefined();
    expect(p.by_article).toEqual([]);
    await expectProgressMatchesStateRules();
  });

  test('no station response ever mentions Out or missed scans', async () => {
    const bodies = [(await today()).body, (await scan(fx.floor1, [fx.box[0]])).body];
    for (const b of bodies) expect(JSON.stringify(b)).not.toMatch(/missed|out_packs|"out"/i);
  });

  test("while the day runs: today's scans are In Stock at once, the day has no Out yet", async () => {
    const sum = await stock('/summary');
    expect(sum.body.latest_count).toBeNull();
    expect(sum.body.today).toMatchObject({ id: counts.c1, count_date: fx.today, scanned: 3 });
    expect(summaryRow(sum.body, fx.boxId, fx.floor1)).toMatchObject({ in_stock_packs: 2 });
    expect(summaryRow(sum.body, fx.boxId, fx.floor1)).not.toHaveProperty('not_counted_packs');
    // Box 2, never scanned, is in no figure: no row, no total.
    expect(summaryRow(sum.body, fx.boxId, null)).toBeUndefined();
    expect(sum.body.totals).not.toHaveProperty('not_counted_packs');

    const list = await stock('/counts');
    expect(list.body.today).toBe(fx.today);
    expect(countRow(list.body, counts.c1)).toMatchObject({ finished: false, found: 3, new_packs: 3, out_packs: null });
    expect(countRow(list.body, counts.c1)).not.toHaveProperty('flagged');

    const out = await stock(`/counts/${counts.c1}/packs?list=out`);
    expect(out.status).toBe(409);
    expect(out.body.message).toBe("Today's count is still in progress — Out shows after midnight");
    expect((await stock(`/counts/${counts.c1}/packs?list=found`)).body.total).toBe(3);
  });

  test('after midnight Day 1 is the baseline: in stock where seen, never-scanned in no figure', async () => {
    await nextDay();
    const res = await stock('/summary');
    expect(res.status).toBe(200);
    // Boxes 0 and 1 seen on floor 1. Box 2 never counted: no floor.
    expect(summaryRow(res.body, fx.boxId, fx.floor1)).toMatchObject({
      in_stock_packs: 2, in_stock_pcs: 200, out_last_packs: 0,
    });
    expect(summaryRow(res.body, fx.boxId, null)).toBeUndefined();
    expect(res.body.totals).not.toHaveProperty('flagged_packs');
    // Carton 0 on floor 1. Carton 1, never scanned, has no row.
    expect(summaryRow(res.body, fx.cartonId, fx.floor1)).toMatchObject({ in_stock_packs: 1 });
    expect(summaryRow(res.body, fx.cartonId, null)).toBeUndefined();
    expect(res.body.totals).toEqual({ in_stock_packs: 3, in_stock_pcs: 210, out_last_packs: 0, out_last_pcs: 0 });
    expect(res.body.latest_count.id).toBe(counts.c1);
    expect(res.body.today).toBeNull();

    const c1 = (await stock(`/counts/${counts.c1}`)).body.count;
    expect(c1).toMatchObject({ finished: true, found: 3, new_packs: 3, out_packs: 0 });
  });
});

describe('Stock counts — day 2: a pack goes Out', () => {
  test('two batches hours apart join the same day: box 1 is not scanned, carton 1 turns up', async () => {
    const morning = await scan(fx.floor1, [fx.box[0]]);
    counts.c2 = morning.body.count.id;
    expect(counts.c2).not.toBe(counts.c1);
    const evening = await scan(fx.floor2, [fx.carton[0], fx.carton[1]]);
    expect(evening.body.count.id).toBe(counts.c2);
    expect(evening.body.scanned).toBe(3);
    // The day's first scan places a pack: carton 0 was on floor 1 yesterday.
    expect(evening.body.results.map((r) => [r.status, r.moved_from])).toEqual([
      ['counted', fx.floor1Name], ['counted', null],
    ]);
    await nextDay();
    // found 3, new 1 (carton 1), Out 1 (box 1). Box 2 is still not scanned:
    // never Out, in no figure.
    expect((await stock(`/counts/${counts.c2}`)).body.count).toMatchObject({ found: 3, new_packs: 1, out_packs: 1 });
  });

  test('summary: box 1 Out on the last count, box 2 still in no figure', async () => {
    const res = await stock('/summary');
    expect(summaryRow(res.body, fx.boxId, fx.floor1)).toMatchObject({
      in_stock_packs: 1, out_last_packs: 1, out_last_pcs: 100,
    });
    expect(summaryRow(res.body, fx.boxId, null)).toBeUndefined();
    expect(summaryRow(res.body, fx.cartonId, fx.floor2)).toMatchObject({ in_stock_packs: 2 });
    expect(summaryRow(res.body, fx.cartonId, fx.floor1)).toBeUndefined();
  });

  test('a day with no scans is no count and changes nothing', async () => {
    const before = (await stock('/summary')).body;
    await nextDay();
    const after = (await stock('/summary')).body;
    expect(after.rows).toEqual(before.rows);
    expect(after.latest_count.id).toBe(counts.c2);
    expect((await stock('/counts')).body.total).toBe(2);
  });

  test("day 2's Out list names the pack without its key", async () => {
    const res = await stock(`/counts/${counts.c2}/packs?list=out`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.rows[0]).toMatchObject({ item_name: fx.boxName, label_no: 2, seen_floor_id: fx.floor1 });
    expect(res.body.rows[0]).not.toHaveProperty('label_key');
  });
});

describe('Stock counts — day 3: an evening delivery, and the Out pack comes back', () => {
  test('morning: a pack seen yesterday but not yet today stays In Stock', async () => {
    counts.c3 = (await scan(fx.floor2, [fx.carton[0]])).body.count.id;
    const res = await stock('/summary');
    // Carton 1 (seen day 2, not yet today) is still In Stock. Box 1 is still Out.
    expect(summaryRow(res.body, fx.cartonId, fx.floor2)).toMatchObject({ in_stock_packs: 2 });
    expect(summaryRow(res.body, fx.boxId, fx.floor1)).toMatchObject({ in_stock_packs: 1, out_last_packs: 1 });
  });

  test('evening: new stock is stickered and scanned -- In Stock before the day ends', async () => {
    fx.evening = await batchWithKeys({ articleId: fx.boxId, packSize: 100, labels: 1 });
    // Expected now: box 0 and both cartons, in stock on day 2. Box 1 was Out,
    // so it is not expected -- and scanning it must not move the figure, or the
    // station would learn it had been Out. Box 2 and the new pack have never
    // been scanned, so they are not expected either.
    expect((await today()).body.progress).toMatchObject({ expected: 3, found: 1 });
    await expectProgressMatchesStateRules();

    const res = await scan(fx.floor1, [fx.evening[0], fx.box[0], fx.box[1]]);
    expect(res.body.count.id).toBe(counts.c3);
    await scan(fx.floor2, [fx.carton[1]]);
    // The new pack and box 1 are scanned, not found: neither was expected.
    expect((await today()).body.progress).toMatchObject({ scanned: 5, expected: 3, found: 3, to_go: 0 });
    await expectProgressMatchesStateRules();

    const sum = await stock('/summary');
    // Box 0, box 1 (back) and the evening pack, all before midnight.
    expect(summaryRow(sum.body, fx.boxId, fx.floor1)).toMatchObject({ in_stock_packs: 3, in_stock_pcs: 300 });
    expect(summaryRow(sum.body, fx.boxId, null)).toBeUndefined();
  });

  test("after midnight: day 3's totals, and day 2's Out total corrects itself with no missed figure", async () => {
    await nextDay();
    expect((await stock(`/counts/${counts.c3}`)).body.count).toMatchObject({ finished: true, found: 5, new_packs: 1, out_packs: 0 });
    const res = await stock('/counts');
    expect(res.status).toBe(200);
    expect(countRow(res.body, counts.c2)).toMatchObject({ out_packs: 0, found: 3 });
    expect(JSON.stringify(res.body)).not.toMatch(/missed/i);
  });

  test('Admin sees the missed scan on day 2, with the key and the day it turned up', async () => {
    const list = await stock('/missed');
    expect(list.status).toBe(200);
    expect(countRow(list.body, counts.c2)).toMatchObject({ found: 3, missed: 1, miss_rate: 25, operators: [OP] });
    expect(countRow(list.body, counts.c3)).toMatchObject({ missed: 0 });

    const packs = await stock(`/missed/${counts.c2}`);
    expect(packs.body.rows).toHaveLength(1);
    const c3Date = countRow((await stock('/counts')).body, counts.c3).count_date;
    expect(packs.body.rows[0]).toMatchObject({
      label_key: Number(fx.box[1]), found_again_count_id: counts.c3, found_again_date: c3Date,
    });
  });
});

describe('Stock counts — days 4 and 5: a short day, and who may see what', () => {
  test('day 4 is short -- only box 0 scanned -- so every other counted pack goes Out', async () => {
    counts.c4 = (await scan(fx.floor1, [fx.box[0]])).body.count.id;
    // Expected: the five packs scanned on day 3. Only box 0 found so far.
    expect(await expectProgressMatchesStateRules()).toMatchObject({ expected: 5, found: 1, to_go: 4 });
    await nextDay();
    // Box 1, the evening pack and both cartons. Box 2 was never counted.
    expect((await stock(`/counts/${counts.c4}`)).body.count).toMatchObject({ found: 1, out_packs: 4 });
  });

  test('day 5 finds the evening pack and carton 0 again: they become missed scans on day 4', async () => {
    counts.c5 = (await scan(fx.floor1, [fx.box[0], fx.evening[0]])).body.count.id;
    await scan(fx.floor2, [fx.carton[0]]);
    // Expected is day 4's only pack, box 0. The evening pack and carton 0 come
    // back from Out: scanned, never expected -- the station cannot tell.
    expect(await expectProgressMatchesStateRules()).toMatchObject({ scanned: 3, expected: 1, found: 1, to_go: 0 });
    await nextDay();
    // Box 1 and carton 1, last seen on day 3, are the only real Outs on day 4.
    expect((await stock(`/counts/${counts.c4}`)).body.count).toMatchObject({ found: 1, out_packs: 2 });
    expect((await stock(`/counts/${counts.c5}`)).body.count).toMatchObject({ found: 3, new_packs: 0, out_packs: 0 });
    expect(countRow((await stock('/missed')).body, counts.c4)).toMatchObject({ found: 1, missed: 2 });
  });

  test('an Employee sees stock and counts, not missed scans, the cross-check or keys', async () => {
    expect((await stock('/summary', asEmployee)).status).toBe(200);
    expect((await stock('/counts', asEmployee)).status).toBe(200);
    expect((await stock(`/counts/${counts.c4}`, asEmployee)).status).toBe(200);
    expect((await stock(`/counts/${counts.c4}/packs?list=found`, asEmployee)).status).toBe(200);
    expect((await stock('/missed', asEmployee)).status).toBe(403);
    expect((await stock(`/missed/${counts.c2}`, asEmployee)).status).toBe(403);
    expect((await stock('/cross-check', asEmployee)).status).toBe(403);
    expect((await stock(`/keys/${fx.box[1]}`, asEmployee)).status).toBe(403);
  });

  test('a station token gets nowhere near /api/stock', async () => {
    for (const path of ['/summary', '/counts', '/missed', '/cross-check']) {
      expect((await stock(path, asStation)).status).toBe(401);
    }
  });

  test('everyone-visible responses carry no keys', async () => {
    for (const path of ['/summary', '/counts', `/counts/${counts.c4}`, `/counts/${counts.c4}/packs?list=out`]) {
      const body = JSON.stringify((await stock(path, asEmployee)).body);
      expect(body).not.toMatch(/label_key/);
      for (const k of [...fx.box, ...fx.carton, ...fx.evening]) expect(body).not.toContain(k);
    }
  });

  test('pack lists: unknown list name, unknown count', async () => {
    expect((await stock(`/counts/${counts.c4}/packs?list=gone`)).status).toBe(400);
    const flagged = await stock(`/counts/${counts.c4}/packs?list=flagged`);
    expect(flagged.status).toBe(400);
    expect(flagged.body.message).toBe('list must be found, new or out');
    expect((await stock('/counts/999999')).status).toBe(404);
  });

  test("a sticker's history: sightings, missed, Out since", async () => {
    const res = await stock(`/keys/${fx.box[1]}`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('out');
    expect(res.body.out_since.count_id).toBe(counts.c4);
    expect(res.body.out_since.count_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(res.body.sightings.map((s) => s.count_id)).toEqual([counts.c1, counts.c3]);
    expect(res.body.missed_on.map((m) => m.count_id)).toEqual([counts.c2]);

    const never = await stock(`/keys/${fx.box[2]}`);
    expect(never.body.status).toBe('not_counted');
    expect(never.body.out_since).toBeNull();

    expect((await stock(`/keys/${fx.unknownKey}`)).status).toBe(404);
    expect((await stock('/keys/12')).status).toBe(400);
  });
});

describe('Stock counts — cross-check against dispatches', () => {
  beforeAll(async () => {
    // A SKU that uses 2 boxes per unit, sold on a test marketplace, and a PO
    // for 50 units dispatched today (IST) -- so 100 boxes should have gone.
    // One more line has no item-code mapping at all.
    const tag = fx.tag;
    fx.market = `SC Market ${tag}`;
    fx.productId = await insertId('INSERT INTO products (sku_code, description) VALUES (?, ?) RETURNING id', [`SC-SKU-${tag}`, 'SC test SKU']);
    await db.execute({
      sql: 'INSERT INTO product_packaging_requirements (product_id, packaging_raw_material_id, qty) VALUES (?, ?, 2)',
      args: [fx.productId, fx.boxId],
    });
    await db.execute({
      sql: 'INSERT INTO product_vendor_codes (product_id, vendor, vendor_item_code) VALUES (?, ?, ?)',
      args: [fx.productId, fx.market, `SCI-${tag}`],
    });
    fx.poId = `SC${tag}`.slice(0, 30);
    await db.execute({
      sql: `INSERT INTO marketplace_pos (po_id, vendor, vendor_po_id, status, dispatch_date, created_by)
            VALUES (?, ?, ?, 'Closed', ?, ?)`,
      args: [fx.poId, fx.market, `VPO-${tag}`, fx.today, fx.adminId],
    });
    await db.execute({
      sql: 'INSERT INTO marketplace_po_lines (po_id, line_no, item_code, qty) VALUES (?, 1, ?, 50), (?, 2, ?, 7)',
      args: [fx.poId, `SCI-${tag}`, fx.poId, `UNMAPPED-${tag}`],
    });
    fx.weekAgo = (await db.execute({ sql: "SELECT date(?, '-10 days') AS d", args: [fx.today] })).rows[0].d;
  });

  test('pieces Out against expected use, per labelled article', async () => {
    const res = await stock(`/cross-check?from=${fx.weekAgo}&to=${fx.today}`);
    expect(res.status).toBe(200);
    expect(res.body.counts_finished).toBe(5);
    expect(res.body.unlinked_lines).toBeGreaterThanOrEqual(1);

    // Boxes: box 1 went Out on day 4 (box 2 was never counted, so never Out)
    // -- 1 pack of 100 against 50 x 2 = 100 expected.
    const box = res.body.rows.find((r) => r.article_id === fx.boxId);
    expect(box).toMatchObject({ out_packs: 1, out_pcs: 100, has_usage: true, expected_pcs: 100, gap_pcs: 0, gap_pct: 0 });

    // Corrugated: no SKU usage, so no expected figure (carton 1 went Out on 4).
    const carton = res.body.rows.find((r) => r.article_id === fx.cartonId);
    expect(carton).toMatchObject({ out_packs: 1, out_pcs: 10, has_usage: false, expected_pcs: null, gap_pcs: null });
  });

  test('a window before any count has no Out', async () => {
    const res = await stock('/cross-check?from=2001-01-01&to=2001-01-07');
    expect(res.body.counts_finished).toBe(0);
    expect(res.body.rows.find((r) => r.article_id === fx.boxId)).toMatchObject({ out_pcs: 0, expected_pcs: 0 });
  });

  test('date validation', async () => {
    expect((await stock('/cross-check?from=last-week&to=2026-03-01')).status).toBe(400);
    expect((await stock('/cross-check?to=2026-3-1')).status).toBe(400);
    const flipped = await stock('/cross-check?from=2026-03-05&to=2026-03-01');
    expect(flipped.status).toBe(400);
    expect(flipped.body.message).toBe('from cannot be after to');
  });
});

// Last, so the cross-check's window above is not moved by day 6.
describe('Stock counts — the Admin sticker list behind Current stock (the XLSX download)', () => {
  test('day 6: one row per pack behind the summary, with its key, status and days', async () => {
    // Box 0, and carton 0 (last seen on floor 2), both scanned on floor 1.
    // The evening pack, last seen on day 5, goes Out on day 6.
    const day6 = await scan(fx.floor1, [fx.box[0], fx.carton[0]]);
    counts.c6 = day6.body.count.id;
    expect(day6.body.results.map((r) => r.moved_from)).toEqual([null, fx.floor2Name]);
    // Progress follows the move: carton 0, on floor 2 on day 5, is found on
    // floor 1 today, so floor 1 expects all three of day 5's packs.
    const p6 = await expectProgressMatchesStateRules();
    expect(p6).toMatchObject({ expected: 3, found: 2, to_go: 1 });
    expect(p6.by_floor.find((f) => f.floor_id === fx.floor1)).toMatchObject({ expected: 3, found: 2 });
    expect(p6.by_floor.find((f) => f.floor_id === fx.floor2)).toBeUndefined();
    await nextDay();
    const days = Object.fromEntries((await stock('/counts')).body.rows.map((c) => [c.id, c.count_date]));

    const res = await stock('/keys');
    expect(res.status).toBe(200);
    const byKey = Object.fromEntries(res.body.rows.map((s) => [String(s.label_key), s]));
    // Box 1 and carton 1 went Out on day 4, not on the last count: not listed.
    // Box 2 has never been scanned: in no figure, so not listed either.
    expect(Object.keys(byKey).sort()).toEqual([fx.box[0], fx.carton[0], fx.evening[0]].sort());
    expect(res.body.total).toBe(3);

    expect(byKey[fx.box[0]]).toMatchObject({
      status: 'in_stock', floor_id: fx.floor1, label_no: 1, label_count: 3,
      first_seen: days[counts.c1], last_seen: days[counts.c6], out_on: null, stickered_on: fx.today,
    });
    expect(byKey[fx.carton[0]]).toMatchObject({ status: 'in_stock', floor_id: fx.floor1, seen_floor_id: fx.floor1 });
    expect(byKey[fx.carton[0]]).not.toHaveProperty('wrong_floor');
    expect(byKey[fx.carton[0]]).not.toHaveProperty('sticker_floor_id');
    expect(byKey[fx.evening[0]]).toMatchObject({
      status: 'out', floor_id: fx.floor1, last_seen: days[counts.c5], out_on: days[counts.c6],
    });

    // The batch list says how many of its keys were ever scanned -- for
    // reference only: box 0 and box 1, never box 2.
    const { rows } = await db.execute({ sql: 'SELECT batch_id FROM label_keys WHERE label_key = ?', args: [Number(fx.box[0])] });
    const batch = await asStation(request(app).get('/api/station/batches')).query({ id: Number(rows[0].batch_id) });
    expect(batch.body.rows[0]).toMatchObject({ key_count: 3, scanned_count: 2 });
  });

  test('each Current stock figure is the count of its rows', async () => {
    const [sum, list] = await Promise.all([stock('/summary'), stock('/keys')]);
    const mine = (r, status) => list.body.rows.filter((s) => s.article_id === r.article_id && s.floor_id === r.floor_id && s.status === status);
    expect(sum.body.rows.length).toBeGreaterThan(0);
    for (const r of sum.body.rows) {
      expect(mine(r, 'in_stock')).toHaveLength(r.in_stock_packs);
      expect(mine(r, 'out')).toHaveLength(r.out_last_packs);
    }
    const t = sum.body.totals;
    expect(list.body.total).toBe(t.in_stock_packs + t.out_last_packs);
    expect(list.body.rows.some((s) => s.status === 'not_counted')).toBe(false);
  });

  test('the floor filter works as on the page, and only Admin/Owner may list keys', async () => {
    expect((await stock(`/keys?floor_id=${fx.floor2}`)).body.total).toBe(0);
    expect((await stock(`/keys?floor_id=${fx.floor1}`)).body.total).toBe(3);
    expect((await stock('/keys')).body.total).toBe(3);
    const bad = await stock('/keys?floor_id=first');
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('floor_id must be a number');
    expect((await stock('/keys', asEmployee)).status).toBe(403);
    expect((await stock('/keys', asStation)).status).toBe(401);
  });
});
