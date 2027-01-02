const request = require('supertest');
const bcrypt = require('bcryptjs');
const { createClient } = require('@libsql/client');
const app = require('../app');
const { db } = require('./helpers/db');
const { STATE_CTES, LIVE_CTES, HELD_ON_DAY_CTES } = require('../src/services/stockCount.service');
const { rebuild, differences } = require('../src/services/stockDaily.service');

// Daily stock counts (migrations 102, 103): the station's scans and the
// portal's reports. The rules under test:
//   THE COUNT IS THE IST DAY. No start, no close -- the day's first scan
//   creates its count, every scan that day joins it (evening deliveries too),
//   and midnight finishes it. Every day with a scan is a full count.
//   Day 1 is the baseline. A pack seen before and missing from a finished day
//   is Out at once. One that comes back WAS there all along (the gap rule,
//   2026-12-20): looking back, every day it was missed on holds it, on the
//   floor it turned up on next, and the earlier day's Out total corrects
//   itself. A sticker never counted is never Out. An entry has no floor (106):
//   a pack has no location until its first scan, then is on the floor of its
//   latest day's scan -- nothing is flagged. ONE SCAN PER PACK PER DAY: the
//   first stands, later ones that day are rejected on any floor. A pack
//   scanned today is In Stock at once, and Out figures move only when a day
//   finishes.
// The per-day Counts, missed scans, the cross-check and a sticker's history
// were dropped from the portal (2026-12-20); dayFacts() below keeps the day's
// found / new / Out figures pinned straight from the scans.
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

// One day's found / new / Out, read off the scans with STATE_CTES -- the
// figures the dropped Counts tab showed, kept to pin the scenario. Out is a
// FINISHED day's only (null for today): last seen on the day before, never
// since -- so a pack that comes back leaves its earlier day's Out.
async function dayFacts(countId) {
  const { rows } = await db.execute({
    sql: `WITH ${STATE_CTES}, d AS (SELECT * FROM days WHERE id = ?)
          SELECT d.finished,
                 (SELECT COUNT(*) FROM stock_count_scans s WHERE s.count_id = d.id) AS found,
                 (SELECT COUNT(*) FROM ks WHERE ks.first_seq = d.seq) AS new_packs,
                 CASE WHEN d.finished THEN (SELECT COUNT(*) FROM ks WHERE ks.last_seq + 1 = d.seq) END AS out_packs
            FROM d`,
    args: [countId],
  });
  const r = rows[0];
  return {
    finished: !!Number(r.finished),
    found: Number(r.found),
    new_packs: Number(r.new_packs),
    out_packs: r.out_packs == null ? null : Number(r.out_packs),
  };
}

const countDate = async (countId) => (await db.execute({
  sql: 'SELECT count_date FROM stock_counts WHERE id = ?', args: [countId],
})).rows[0].count_date;

// The packs held on each finished day (HELD_ON_DAY_CTES, the Stock value
// tab's past day) must match the state rules: held on D <=> first_seq <=
// seq(D) <= last_seq, on the floor of the first sighting on or after D --
// where it turned up next. Checks every finished day; returns
// { count_date: [[key, floor_id], ...] } for HELD_ON_DAY_CTES.
async function expectHeldMatchesStateRules() {
  const days = (await db.execute(
    "SELECT count_date FROM stock_counts WHERE count_date < date('now', '+5 hours', '+30 minutes') ORDER BY count_date",
  )).rows.map((r) => r.count_date);
  const pairs = (rows) => rows.map((r) => [String(r.label_key), Number(r.floor_id)]).sort((a, b) => a[0].localeCompare(b[0]));
  const held = {};
  for (const d of days) {
    const got = await db.execute({
      sql: `WITH ${HELD_ON_DAY_CTES} SELECT label_key, floor_id FROM packs`,
      args: [d, d],
    });
    const rule = await db.execute({
      sql: `WITH ${STATE_CTES}, d AS (SELECT seq FROM days WHERE count_date = ?)
            SELECT ks.label_key,
                   (SELECT s.floor_id FROM stock_count_scans s JOIN days x ON x.id = s.count_id
                     WHERE s.label_key = ks.label_key AND x.seq >= (SELECT seq FROM d)
                     ORDER BY x.seq LIMIT 1) AS floor_id
              FROM ks
             WHERE ks.first_seq <= (SELECT seq FROM d) AND ks.last_seq >= (SELECT seq FROM d)`,
      args: [d],
    });
    expect(pairs(got.rows)).toEqual(pairs(rule.rows));
    held[d] = pairs(got.rows);
  }
  return held;
}

// Current stock reads LIVE_CTES -- the newest three counts -- instead of every
// sighting. It must hold exactly the packs the full rules call In Stock or Out
// on the last count, each with the same status, floor and article.
async function expectLiveMatchesStateRules() {
  const figures = async (ctes) => (await db.execute(
    `WITH ${ctes} SELECT label_key, batch_id, label_no, article_id, pack_size, last_seq, status, seen_floor_id
       FROM kstate WHERE status = 'in_stock' OR (status = 'out' AND last_seq = (SELECT seq FROM latest) - 1)
      ORDER BY label_key`,
  )).rows.map((r) => ({ ...r }));
  const live = await figures(LIVE_CTES);
  expect(live).toEqual(await figures(STATE_CTES));
  return live;
}

// The saved summary (119) against the full state rules, for EVERY day, today
// included: who was held on it and where (first_seq <= seq <= last_seq, on the
// floor of the first sighting on or after it), and whose last sighting it was.
// Written from STATE_CTES, not from the rebuild's own SQL, so neither can hide a
// mistake in the other.
async function expectSummaryMatchesStateRules() {
  const figures = ['held_packs', 'held_qty', 'last_packs', 'last_qty'];
  const shape = (rows) => rows
    .map((r) => [Number(r.count_id), Number(r.floor_id), Number(r.article_id), ...figures.map((f) => Number(r[f]))])
    .filter((r) => r.slice(3).some((n) => n !== 0))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const rule = await db.execute(`
    WITH ${STATE_CTES}, held AS (
      SELECT d.id AS count_id, ks.label_key, (ks.last_seq = d.seq) AS is_last,
             (SELECT s.floor_id FROM stock_count_scans s JOIN days x ON x.id = s.count_id
               WHERE s.label_key = ks.label_key AND x.seq >= d.seq ORDER BY x.seq LIMIT 1) AS floor_id
        FROM days d JOIN ks ON ks.first_seq <= d.seq AND ks.last_seq >= d.seq)
    SELECT h.count_id, h.floor_id, b.article_id,
           COUNT(*) AS held_packs, SUM(b.pack_size) AS held_qty,
           SUM(h.is_last) AS last_packs, SUM(h.is_last * b.pack_size) AS last_qty
      FROM held h JOIN label_keys k ON k.label_key = h.label_key JOIN label_batches b ON b.id = k.batch_id
     GROUP BY h.count_id, h.floor_id, b.article_id`);
  const saved = shape((await db.execute('SELECT * FROM stock_daily')).rows);
  expect(saved).toEqual(shape(rule.rows));
  return saved;
}

// Whatever a test did, the summary still agrees with the scans.
afterEach(async () => { expect(await differences(db)).toEqual([]); });

// Midnight, and the live figures still match on both sides of it.
async function nextDayChecked() {
  await expectLiveMatchesStateRules();
  await expectSummaryMatchesStateRules();
  await nextDay();
  await expectLiveMatchesStateRules();
  await expectSummaryMatchesStateRules();
}

// The running total (118) against the scans themselves.
async function expectTotalsMatchScans() {
  const { rows } = await db.execute(
    'SELECT c.id, c.scanned, (SELECT COUNT(*) FROM stock_count_scans s WHERE s.count_id = c.id) AS n FROM stock_counts c',
  );
  for (const r of rows) expect([r.id, r.scanned]).toEqual([r.id, r.n]);
}

const summaryRow = (body, articleId, floorId) => body.rows.find((r) => r.article_id === articleId && r.floor_id === floorId);
// A Stock value row: test floors have no warehouse, so every row is warehouse null.
const valueRow = (body, articleId) => body.rows.find((r) => r.warehouse_id === null && r.article_id === articleId);

beforeAll(async () => {
  const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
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
    expect(await dayFacts(counts.c1)).toMatchObject({ found: 3, new_packs: 3 });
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

    expect(await dayFacts(counts.c1)).toEqual({ finished: false, found: 3, new_packs: 3, out_packs: null });
    // Stock value lists today as live, and no finished day to pick yet.
    const val = await stock('/value');
    expect(val.body).toMatchObject({ date: fx.today, live: true, days: [] });
    expect(valueRow(val.body, fx.boxId)).toMatchObject({ packs: 2, qty: 200 });
  });

  test('after midnight Day 1 is the baseline: in stock where seen, never-scanned in no figure', async () => {
    await nextDayChecked();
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

    expect(await dayFacts(counts.c1)).toEqual({ finished: true, found: 3, new_packs: 3, out_packs: 0 });
    fx.d1 = await countDate(counts.c1);
    expect((await stock('/value')).body.days).toEqual([fx.d1]);
    await expectHeldMatchesStateRules();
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
    await nextDayChecked();
    // found 3, new 1 (carton 1), Out 1 (box 1). Box 2 is still not scanned:
    // never Out, in no figure.
    expect(await dayFacts(counts.c2)).toMatchObject({ found: 3, new_packs: 1, out_packs: 1 });
    fx.d2 = await countDate(counts.c2);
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
    await nextDayChecked();
    const after = (await stock('/summary')).body;
    expect(after.rows).toEqual(before.rows);
    expect(after.latest_count.id).toBe(counts.c2);
    expect((await db.execute('SELECT COUNT(*) AS n FROM stock_counts')).rows[0].n).toBe(2);
    // Days move with nextDay(); read them again.
    fx.d1 = await countDate(counts.c1);
    fx.d2 = await countDate(counts.c2);
  });

  test("Stock value on day 2: box 1 is not there -- it went Out, as far as anyone knows", async () => {
    const res = await stock(`/value?date=${fx.d2}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: fx.d2, live: false, days: [fx.d2, fx.d1] });
    expect(valueRow(res.body, fx.boxId)).toMatchObject({ packs: 1, qty: 100 });
    expect(valueRow(res.body, fx.cartonId)).toMatchObject({ packs: 2, qty: 20 });
    expect(JSON.stringify(res.body)).not.toMatch(/label_key/);
    await expectHeldMatchesStateRules();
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

  test('box 1 is back, so it was there on day 2 all along -- even before midnight', async () => {
    // Day 2 (still dated yesterday, today being day 3) now holds box 1 too.
    const d2 = await countDate(counts.c2);
    const res = await stock(`/value?date=${d2}`);
    expect(valueRow(res.body, fx.boxId)).toMatchObject({ packs: 2, qty: 200 });
    const held = await expectHeldMatchesStateRules();
    // On the floor it turned up on next: day 3's floor 1.
    expect(held[d2]).toContainEqual([fx.box[1], fx.floor1]);
  });

  test("after midnight: day 3's totals, and day 2's Out total corrects itself", async () => {
    await nextDayChecked();
    expect(await dayFacts(counts.c3)).toEqual({ finished: true, found: 5, new_packs: 1, out_packs: 0 });
    expect(await dayFacts(counts.c2)).toMatchObject({ out_packs: 0, found: 3 });
    // Day 2 holds box 0 and box 1 -- one scanned, one missed -- and both cartons.
    const res = await stock(`/value?date=${await countDate(counts.c2)}`);
    expect(valueRow(res.body, fx.boxId)).toMatchObject({ packs: 2, qty: 200 });
    expect(valueRow(res.body, fx.cartonId)).toMatchObject({ packs: 2 });
    expect(JSON.stringify(res.body)).not.toMatch(/missed/i);
    await expectHeldMatchesStateRules();
  });
});

describe('Stock counts — days 4 and 5: a short day, and who may see what', () => {
  test('day 4 is short -- only box 0 scanned -- so every other counted pack goes Out', async () => {
    counts.c4 = (await scan(fx.floor1, [fx.box[0]])).body.count.id;
    // Expected: the five packs scanned on day 3. Only box 0 found so far.
    expect(await expectProgressMatchesStateRules()).toMatchObject({ expected: 5, found: 1, to_go: 4 });
    await nextDayChecked();
    // Box 1, the evening pack and both cartons. Box 2 was never counted.
    expect(await dayFacts(counts.c4)).toMatchObject({ found: 1, out_packs: 4 });
    const res = await stock(`/value?date=${await countDate(counts.c4)}`);
    expect(valueRow(res.body, fx.boxId)).toMatchObject({ packs: 1 });
    expect(valueRow(res.body, fx.cartonId)).toBeUndefined();
  });

  test('day 5 finds the evening pack and carton 0 again: day 4 held them after all', async () => {
    counts.c5 = (await scan(fx.floor1, [fx.box[0], fx.evening[0]])).body.count.id;
    await scan(fx.floor2, [fx.carton[0]]);
    // Expected is day 4's only pack, box 0. The evening pack and carton 0 come
    // back from Out: scanned, never expected -- the station cannot tell.
    expect(await expectProgressMatchesStateRules()).toMatchObject({ scanned: 3, expected: 1, found: 1, to_go: 0 });
    await nextDayChecked();
    // Box 1 and carton 1, last seen on day 3, are the only real Outs on day 4.
    expect(await dayFacts(counts.c4)).toMatchObject({ found: 1, out_packs: 2 });
    expect(await dayFacts(counts.c5)).toMatchObject({ found: 3, new_packs: 0, out_packs: 0 });
    // Day 4 now holds box 0 (scanned), the evening pack and carton 0 (missed,
    // seen again on day 5). Box 1 and carton 1 are gone.
    const res = await stock(`/value?date=${await countDate(counts.c4)}`);
    expect(valueRow(res.body, fx.boxId)).toMatchObject({ packs: 2, qty: 200 });
    expect(valueRow(res.body, fx.cartonId)).toMatchObject({ packs: 1, qty: 10 });
    const held = await expectHeldMatchesStateRules();
    expect(held[await countDate(counts.c4)].map(([k]) => k).sort())
      .toEqual([fx.box[0], fx.evening[0], fx.carton[0]].sort());
  });

  test('an Employee sees Current stock -- not Stock Value (until given the page) or keys', async () => {
    expect((await stock('/summary', asEmployee)).status).toBe(200);
    expect((await stock('/value', asEmployee)).status).toBe(403);
    expect((await stock('/keys', asEmployee)).status).toBe(403);
  });

  test('Counts, missed scans, the cross-check and sticker history are gone', async () => {
    for (const path of ['/counts', `/counts/${counts.c4}`, `/counts/${counts.c4}/packs?list=out`,
      '/missed', `/missed/${counts.c2}`, '/cross-check', `/keys/${fx.box[1]}`]) {
      expect((await stock(path)).status).toBe(404);
    }
  });

  test('a station token gets nowhere near /api/stock', async () => {
    for (const path of ['/summary', '/value', '/keys']) {
      expect((await stock(path, asStation)).status).toBe(401);
    }
  });

  test('Current stock and Stock value responses carry no keys', async () => {
    const bodies = [(await stock('/summary', asEmployee)).body, (await stock('/value')).body,
      (await stock(`/value?date=${await countDate(counts.c4)}`)).body];
    for (const b of bodies) {
      const body = JSON.stringify(b);
      expect(body).not.toMatch(/label_key/);
      for (const k of [...fx.box, ...fx.carton, ...fx.evening]) expect(body).not.toContain(k);
    }
  });
});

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
    await nextDayChecked();
    await expectHeldMatchesStateRules();
    const days = Object.fromEntries((await db.execute('SELECT id, count_date FROM stock_counts')).rows
      .map((c) => [Number(c.id), c.count_date]));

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

describe('Stock counts — the running total (118)', () => {
  test('every day so far carries the number of its scans', async () => {
    await expectTotalsMatchScans();
  });

  test('repeats and unknown keys do not move it; a batch moves it by what it counted', async () => {
    const first = await scan(fx.floor1, [fx.box[0], fx.unknownKey]);
    counts.c7 = first.body.count.id;
    expect(first.body.scanned).toBe(1);
    expect((await scan(fx.floor2, [fx.box[0]])).body.scanned).toBe(1);
    expect((await scan(fx.floor1, [fx.unknownKey])).body.scanned).toBe(1);
    expect((await scan(fx.floor1, [fx.box[0], fx.box[1], fx.carton[0]])).body.scanned).toBe(3);
    await expectTotalsMatchScans();
  });

  // One after the other: Turso makes a second writer wait, but the local test
  // file answers 'database is locked'.
  test('two phones add to the same total', async () => {
    const a = await scan(fx.floor1, [fx.carton[1]], 'A');
    const b = await scan(fx.floor2, [fx.evening[0]], 'B');
    expect([a.body.scanned, b.body.scanned]).toEqual([4, 5]);
    await expectTotalsMatchScans();
  });

  test('NULL (118 run ahead of the deploy): every figure is still right, and the next scan fills it', async () => {
    await db.execute({ sql: 'UPDATE stock_counts SET scanned = NULL WHERE id = ?', args: [counts.c7] });
    expect((await today()).body).toMatchObject({ count: { scanned: 5 }, progress: { scanned: 5 } });
    expect((await stock('/summary')).body.today).toMatchObject({ scanned: 5 });
    expect((await scan(fx.floor1, [fx.box[0]])).body.scanned).toBe(5); // a repeat
    expect((await scan(fx.floor1, [fx.box[2]])).body.scanned).toBe(6);
    await expectTotalsMatchScans();
  });

  test('a finished day is given without its total, as before', async () => {
    const res = await today();
    expect(res.body.last_finished.id).toBe(counts.c6);
    expect(res.body.last_finished).not.toHaveProperty('scanned');
    expect((await stock('/summary')).body.latest_count).not.toHaveProperty('scanned');
  });
});

describe('Stock counts — the saved summary (119)', () => {
  const saved = async () => (await db.execute(
    `SELECT d.* FROM stock_daily d WHERE held_packs <> 0 OR last_packs <> 0 ORDER BY count_id, floor_id, article_id`,
  )).rows.map((r) => ({ ...r }));
  const people = async (countId) => Object.fromEntries((await db.execute({
    sql: 'SELECT operator, scanned FROM stock_count_people WHERE count_id = ?', args: [countId],
  })).rows.map((r) => [r.operator, Number(r.scanned)]));

  test('a day so far: who scanned how many, repeats and unknown keys not counted', async () => {
    expect(await people(counts.c7)).toEqual({ [OP]: 4, A: 1, B: 1 });
    await scan(fx.floor1, [fx.carton[1], fx.unknownKey], 'B'); // already scanned by A
    expect(await people(counts.c7)).toEqual({ [OP]: 4, A: 1, B: 1 });
  });

  test('a pack missed on several days turns up on another floor: every missed day gains it there', async () => {
    await nextDayChecked();
    // Two short days without carton 1, last scanned on floor 1.
    const missed = [];
    for (let i = 0; i < 2; i += 1) {
      missed.push((await scan(fx.floor1, [fx.box[0]])).body.count.id);
      await nextDayChecked();
    }
    const cartonsOn = async (countId) => (await saved())
      .filter((r) => r.count_id === countId && r.article_id === fx.cartonId)
      .map((r) => [r.floor_id, r.held_packs, r.held_qty, r.last_packs]);
    for (const id of missed) expect(await cartonsOn(id)).toEqual([]);

    const back = await scan(fx.floor2, [fx.carton[1]]);
    expect(back.body.results[0]).toMatchObject({ status: 'counted', moved_from: fx.floor1Name });
    for (const id of missed) expect(await cartonsOn(id)).toEqual([[fx.floor2, 1, 10, 0]]);
    expect(await cartonsOn(back.body.count.id)).toEqual([[fx.floor2, 1, 10, 1]]);
    await expectSummaryMatchesStateRules();
  });

  test('one request with packs of every kind: new, seen yesterday, long missed, repeated, unknown', async () => {
    const extra = await batchWithKeys({ articleId: fx.cartonId, packSize: 7, labels: 2 });
    const res = await scan(fx.floor1, [extra[0], fx.box[0], fx.box[1], fx.carton[1], fx.unknownKey, extra[1]], 'C');
    expect(res.body.results.map((r) => r.status))
      .toEqual(['counted', 'counted', 'counted', 'already_counted', 'unknown', 'counted']);
    expect(res.body.scanned).toBe(5);
    expect(await people(res.body.count.id)).toEqual({ [OP]: 1, C: 4 });
    await expectSummaryMatchesStateRules();
  });

  test('a rebuild from the scans gives the very same figures', async () => {
    const before = await saved();
    expect(before.length).toBeGreaterThan(5);
    await rebuild(db);
    expect(await saved()).toEqual(before);
    await db.execute('DELETE FROM stock_daily');
    await db.execute('DELETE FROM stock_count_people');
    expect((await differences(db)).length).toBeGreaterThan(0);
    await rebuild(db);
    expect(await saved()).toEqual(before);
  });

  test('119 ahead of the deploy: scans on an unfilled summary, then the rebuild puts it right', async () => {
    await db.execute('DELETE FROM stock_daily');
    await db.execute('DELETE FROM stock_count_people');
    const res = await scan(fx.floor1, [fx.carton[0]]);
    expect(res.body.results[0].status).toBe('counted');
    expect((await differences(db)).length).toBeGreaterThan(0);
    await rebuild(db);
    await expectSummaryMatchesStateRules();
  });

  test('a wrong figure is found', async () => {
    await db.execute('UPDATE stock_daily SET held_packs = held_packs + 1 WHERE rowid = (SELECT MIN(rowid) FROM stock_daily)');
    expect(await differences(db)).toEqual([expect.objectContaining({ table: 'stock_daily' })]);
    await rebuild(db);
  });

  test('a scan that fails part-way leaves nothing behind', async () => {
    const counts0 = (await db.execute('SELECT COUNT(*) AS n FROM stock_count_scans')).rows[0].n;
    await db.execute("CREATE TRIGGER sc_fail BEFORE INSERT ON stock_count_people BEGIN SELECT RAISE(ABORT, 'no'); END");
    try {
      expect((await scan(fx.floor1, [fx.evening[0]])).status).toBe(500);
    } finally {
      await db.execute('DROP TRIGGER sc_fail');
    }
    expect((await db.execute('SELECT COUNT(*) AS n FROM stock_count_scans')).rows[0].n).toBe(counts0);
    expect((await scan(fx.floor1, [fx.evening[0]])).body.results[0].status).toBe('counted');
  });
});

describe('Stock counts — what is read (Turso bills by the row)', () => {
  // On its own connection: in the local test file an EXPLAIN holds its read open,
  // and the app's next write would answer 'database is locked'.
  const plan = async (sql, args = []) => {
    const own = createClient({ url: process.env.TURSO_DATABASE_URL });
    try {
      return (await own.execute({ sql: `EXPLAIN QUERY PLAN ${sql}`, args })).rows.map((r) => r.detail);
    } finally {
      own.close();
    }
  };

  test('live stock and a past day start from the days, never from every scan', async () => {
    const live = await plan(`WITH ${LIVE_CTES} SELECT * FROM kstate`);
    const held = await plan(`WITH ${HELD_ON_DAY_CTES} SELECT * FROM packs`, [fx.today, fx.today]);
    for (const p of [live, held]) {
      expect(p.filter((d) => /^SCAN s\b/.test(d))).toEqual([]);
      expect(p.some((d) => /^SEARCH s USING .*\(count_id=\?\)/.test(d))).toBe(true);
    }
  });

  test('progress reads the last finished day once, then only today', async () => {
    await today();
    const spy = jest.spyOn(db, 'execute');
    try {
      const p = await expectProgressMatchesStateRules();
      expect(p.expected).toBeGreaterThan(0);
      const asked = spy.mock.calls.map(([s]) => (typeof s === 'string' ? s : s.sql)).filter((s) => !/\bks AS\b/.test(s));
      expect(asked.filter((s) => /FROM stock_count_scans s\s+JOIN label_keys/.test(s))).toEqual([]);
      expect(asked.filter((s) => /SELECT label_key, floor_id, scanned_by FROM stock_count_scans/.test(s))).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  test('a scan never counts the day again', async () => {
    const spy = jest.spyOn(db, 'execute');
    try {
      const { scanned } = (await today()).body.count;
      spy.mockClear();
      expect((await scan(fx.floor1, [fx.box[0]])).body.scanned).toBe(scanned);
      const asked = spy.mock.calls.map(([s]) => (typeof s === 'string' ? s : s.sql));
      expect(asked.filter((s) => /COUNT\(\*\)/.test(s))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('Sticker batches — a page is picked first, then counted', () => {
  test('the pages add up to the whole list: same rows, same order, same counts', async () => {
    for (let i = 0; i < 11; i += 1) await batchWithKeys({ articleId: fx.boxId, packSize: 5, labels: 1 });
    // One still a draft: drafts come first.
    await asStation(request(app).post('/api/station/batches')).send({
      outbound_vendor_id: fx.vendorId, article_id: fx.cartonId, pack_size: 7, label_count: 2, operator: OP,
    });
    const get = (q) => asStation(request(app).get('/api/station/batches')).query(q);
    for (const filter of [{}, { vendor_id: fx.vendorId }]) {
      const all = (await get({ ...filter, page_size: 'all' })).body;
      expect(all.total).toBeGreaterThan(10);
      expect(all.rows[0].is_generated).toBe(false);
      const paged = [];
      for (let page = 1; paged.length < all.total; page += 1) {
        const res = (await get({ ...filter, page, page_size: 10 })).body;
        expect(res).toMatchObject({ total: all.total, page, page_size: 10 });
        expect(res.rows.length).toBeGreaterThan(0);
        paged.push(...res.rows);
      }
      expect(paged).toEqual(all.rows);
    }
  });
});
