const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../app');
const { db } = require('./helpers/db');
const { STATE_CTES, HELD_ON_DAY_CTES } = require('./helpers/stockRules');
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

// The Stock page (GET /api/stock), its articles with the ones gathered under a
// raw product taken out again.
const articlesOf = (body) => body.rows.flatMap((r) => r.articles || [r]);
const articleRow = (body, articleId) => articlesOf(body).find((r) => r.id === articleId);
const floorRow = (body, articleId, floorId) => articleRow(body, articleId)?.floors.find((f) => f.floor_id === floorId);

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

// The station's progress must match the full state rules: still to find = in
// stock on the last finished count and not scanned today, where it was last
// seen. The app reads it from the saved summary. Returns the progress.
async function expectProgressMatchesStateRules() {
  const res = await today();
  expect(res.status).toBe(200);
  const p = res.body.progress;
  const countId = res.body.count ? res.body.count.id : 0;
  const { rows } = await db.execute({
    sql: `WITH ${STATE_CTES},
            waiting AS (SELECT st.article_id, st.seen_floor_id AS floor_id FROM kstate st
                         WHERE st.last_seq = (SELECT seq FROM latest) AND (SELECT seq FROM latest) > 0)
          SELECT 'floor' AS dim, floor_id AS id, COUNT(*) AS n FROM waiting GROUP BY floor_id
          UNION ALL SELECT 'article', article_id, COUNT(*) FROM waiting GROUP BY article_id
          UNION ALL SELECT 'scanned', floor_id, COUNT(*) FROM stock_count_scans WHERE count_id = ? GROUP BY floor_id`,
    args: [countId],
  });
  const byId = (a, b) => a[0] - b[0];
  const rule = (dim) => rows.filter((r) => r.dim === dim).map((r) => [Number(r.id), Number(r.n)]).sort(byId);
  const figures = (list, key, id) => list.filter((r) => r[key] > 0).map((r) => [r[id], r[key]]).sort(byId);
  expect(figures(p.by_floor, 'to_go', 'floor_id')).toEqual(rule('floor'));
  expect(figures(p.by_floor, 'scanned', 'floor_id')).toEqual(rule('scanned'));
  expect(figures(p.by_article, 'to_go', 'article_id')).toEqual(rule('article'));
  const sum = (list) => list.reduce((n, [, v]) => n + v, 0);
  expect([p.to_go, p.scanned]).toEqual([sum(rule('floor')), sum(rule('scanned'))]);
  expect(p.by_operator.reduce((n, o) => n + o.scanned, 0)).toBe(p.scanned);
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

// The live page must hold exactly the packs the full rules call In Stock, and
// Out on the last count, per article and floor.
async function expectLiveMatchesStateRules() {
  const res = await stock('');
  expect(res.status).toBe(200);
  const shown = articlesOf(res.body).flatMap((a) => a.floors.map((f) => [a.id, f.floor_id, f.packs, f.qty, f.out_packs, f.out_qty]));
  const { rows } = await db.execute(`
    WITH ${STATE_CTES}, st AS (
      SELECT article_id, seen_floor_id, pack_size, status = 'in_stock' AS here,
             (status = 'out' AND last_seq = (SELECT seq FROM latest) - 1) AS gone FROM kstate)
    SELECT article_id, seen_floor_id, SUM(here) AS a, SUM(here * pack_size) AS b, SUM(gone) AS c, SUM(gone * pack_size) AS d
      FROM st WHERE here OR gone GROUP BY article_id, seen_floor_id`);
  const order = (x, y) => x[0] - y[0] || x[1] - y[1];
  expect(shown.sort(order)).toEqual(rows.map((r) => ['article_id', 'seen_floor_id', 'a', 'b', 'c', 'd'].map((k) => Number(r[k]))).sort(order));
  return res.body;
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
    expect(res.body.progress).toEqual({ scanned: 0, to_go: 0, by_operator: [], by_floor: [], by_article: [] });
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
    const page = (await stock('')).body;
    expect(floorRow(page, fx.cartonId, fx.floor1)).toMatchObject({ packs: 1 });
    expect(floorRow(page, fx.cartonId, fx.floor2)).toBeUndefined();
    expect(await dayFacts(counts.c1)).toMatchObject({ found: 3, new_packs: 3 });
  });

  test('progress on Day 1: first-ever scans are counted, and nothing is waited for', async () => {
    const res = await today();
    expect(res.body.count.id).toBe(counts.c1);
    const p = res.body.progress;
    // There is no finished day yet. Box 2 and carton 1, never scanned, are in no
    // figure and have no row.
    expect(p).toEqual({
      scanned: 3, to_go: 0, by_article: [],
      by_operator: [{ operator: OP, scanned: 3 }],
      by_floor: [{ floor_id: fx.floor1, floor_name: fx.floor1Name, scanned: 3, to_go: 0 }],
    });
    await expectProgressMatchesStateRules();
  });

  test('no station response ever mentions Out or missed scans', async () => {
    const bodies = [(await today()).body, (await scan(fx.floor1, [fx.box[0]])).body];
    for (const b of bodies) expect(JSON.stringify(b)).not.toMatch(/missed|out_packs|"out"/i);
  });

  test("while the day runs: today's scans are In Stock at once, the day has no Out yet", async () => {
    const res = await stock('');
    // Live, and no finished day to pick yet.
    expect(res.body).toMatchObject({ date: fx.today, live: true, days: [], last_count: null, scanned_today: 3 });
    // Box 2, never scanned, is in no figure.
    expect(articleRow(res.body, fx.boxId)).toMatchObject({ packs: 2, qty: 200, out_packs: 0 });
    expect(floorRow(res.body, fx.boxId, fx.floor1)).toMatchObject({ packs: 2, qty: 200, floor_name: fx.floor1Name });
    expect(await dayFacts(counts.c1)).toEqual({ finished: false, found: 3, new_packs: 3, out_packs: null });
  });

  test('after midnight Day 1 is the baseline: in stock where seen, never-scanned in no figure', async () => {
    await nextDayChecked();
    fx.d1 = await countDate(counts.c1);
    const res = await stock('');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ live: true, days: [fx.d1], last_count: fx.d1, scanned_today: null });
    // Boxes 0 and 1 and carton 0, seen on floor 1. Box 2 and carton 1, never
    // counted, are in no figure.
    expect(articleRow(res.body, fx.boxId)).toMatchObject({ packs: 2, qty: 200, out_packs: 0 });
    expect(articleRow(res.body, fx.cartonId)).toMatchObject({ packs: 1, qty: 10, out_packs: 0 });
    for (const id of [fx.boxId, fx.cartonId]) expect(articleRow(res.body, id).floors.map((f) => f.floor_id)).toEqual([fx.floor1]);

    expect(await dayFacts(counts.c1)).toEqual({ finished: true, found: 3, new_packs: 3, out_packs: 0 });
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

  test('the page: box 1 Out on the last count, box 2 still in no figure', async () => {
    const { body } = await stock('');
    expect(floorRow(body, fx.boxId, fx.floor1)).toMatchObject({ packs: 1, qty: 100, out_packs: 1, out_qty: 100 });
    expect(articleRow(body, fx.boxId)).toMatchObject({ packs: 1, out_packs: 1 });
    expect(articleRow(body, fx.cartonId).floors).toEqual([expect.objectContaining({ floor_id: fx.floor2, packs: 2 })]);
  });

  test('a day with no scans is no count and changes nothing', async () => {
    const before = (await stock('')).body;
    await nextDayChecked();
    const after = (await stock('')).body;
    expect(after.rows).toEqual(before.rows);
    expect(after.last_count).toBe(await countDate(counts.c2));
    expect((await db.execute('SELECT COUNT(*) AS n FROM stock_counts')).rows[0].n).toBe(2);
    // Days move with nextDay(); read them again.
    fx.d1 = await countDate(counts.c1);
    fx.d2 = await countDate(counts.c2);
  });

  test("the page on day 2: box 1 is not there -- it went Out, as far as anyone knows", async () => {
    const res = await stock(`?date=${fx.d2}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: fx.d2, live: false, days: [fx.d2, fx.d1] });
    expect(articleRow(res.body, fx.boxId)).toMatchObject({ packs: 1, qty: 100 });
    expect(articleRow(res.body, fx.cartonId)).toMatchObject({ packs: 2, qty: 20 });
    expect(JSON.stringify(res.body)).not.toMatch(/label_key/);
    await expectHeldMatchesStateRules();
  });
});

describe('Stock counts — day 3: an evening delivery, and the Out pack comes back', () => {
  test('morning: a pack seen yesterday but not yet today stays In Stock', async () => {
    counts.c3 = (await scan(fx.floor2, [fx.carton[0]])).body.count.id;
    const res = await stock('');
    // Carton 1 (seen day 2, not yet today) is still In Stock. Box 1 is still Out.
    expect(floorRow(res.body, fx.cartonId, fx.floor2)).toMatchObject({ packs: 2 });
    expect(floorRow(res.body, fx.boxId, fx.floor1)).toMatchObject({ packs: 1, out_packs: 1 });
  });

  test('evening: new stock is stickered and scanned -- In Stock before the day ends', async () => {
    fx.evening = await batchWithKeys({ articleId: fx.boxId, packSize: 100, labels: 1 });
    // In stock on day 2: box 0 and both cartons, and carton 0 is found. Box 1
    // was Out, so it is not waited for -- and scanning it must not move the
    // figure, or the station would learn it had been Out. Box 2 and the new pack
    // have never been scanned, so they are not waited for either.
    expect((await today()).body.progress).toMatchObject({ scanned: 1, to_go: 2 });
    await expectProgressMatchesStateRules();

    const res = await scan(fx.floor1, [fx.evening[0], fx.box[1]]);
    expect(res.body.count.id).toBe(counts.c3);
    expect((await today()).body.progress).toMatchObject({ scanned: 3, to_go: 2 });
    await scan(fx.floor1, [fx.box[0]]);
    await scan(fx.floor2, [fx.carton[1]]);
    expect((await today()).body.progress).toMatchObject({ scanned: 5, to_go: 0, by_article: [] });
    await expectProgressMatchesStateRules();

    // Box 0, box 1 (back) and the evening pack, all before midnight.
    expect(articleRow((await stock('')).body, fx.boxId)).toMatchObject({ packs: 3, qty: 300 });
  });

  test('box 1 is back, so it was there on day 2 all along -- even before midnight', async () => {
    // Day 2 (still dated yesterday, today being day 3) now holds box 1 too.
    const d2 = await countDate(counts.c2);
    const res = await stock(`?date=${d2}`);
    expect(articleRow(res.body, fx.boxId)).toMatchObject({ packs: 2, qty: 200 });
    const held = await expectHeldMatchesStateRules();
    // On the floor it turned up on next: day 3's floor 1.
    expect(held[d2]).toContainEqual([fx.box[1], fx.floor1]);
  });

  test("after midnight: day 3's totals, and day 2's Out total corrects itself", async () => {
    await nextDayChecked();
    expect(await dayFacts(counts.c3)).toEqual({ finished: true, found: 5, new_packs: 1, out_packs: 0 });
    expect(await dayFacts(counts.c2)).toMatchObject({ out_packs: 0, found: 3 });
    // Day 2 holds box 0 and box 1 -- one scanned, one missed -- and both cartons.
    const res = await stock(`?date=${await countDate(counts.c2)}`);
    expect(articleRow(res.body, fx.boxId)).toMatchObject({ packs: 2, qty: 200 });
    expect(articleRow(res.body, fx.cartonId)).toMatchObject({ packs: 2 });
    expect(JSON.stringify(res.body)).not.toMatch(/missed/i);
    await expectHeldMatchesStateRules();
  });
});

describe('Stock counts — days 4 and 5: a short day, and who may see what', () => {
  test('day 4 is short -- only box 0 scanned -- so every other counted pack goes Out', async () => {
    counts.c4 = (await scan(fx.floor1, [fx.box[0]])).body.count.id;
    // Of the five packs scanned on day 3, only box 0 is found so far.
    expect(await expectProgressMatchesStateRules()).toMatchObject({ scanned: 1, to_go: 4 });
    await nextDayChecked();
    // Box 1, the evening pack and both cartons. Box 2 was never counted.
    expect(await dayFacts(counts.c4)).toMatchObject({ found: 1, out_packs: 4 });
    const res = await stock(`?date=${await countDate(counts.c4)}`);
    expect(articleRow(res.body, fx.boxId)).toMatchObject({ packs: 1 });
    expect(articleRow(res.body, fx.cartonId)).toBeUndefined();
  });

  test('day 5 finds the evening pack and carton 0 again: day 4 held them after all', async () => {
    counts.c5 = (await scan(fx.floor1, [fx.box[0], fx.evening[0]])).body.count.id;
    await scan(fx.floor2, [fx.carton[0]]);
    // Day 4 had one pack, box 0, and it is found. The evening pack and carton 0
    // come back from Out: scanned, never waited for -- the station cannot tell.
    expect(await expectProgressMatchesStateRules()).toMatchObject({ scanned: 3, to_go: 0 });
    await nextDayChecked();
    // Box 1 and carton 1, last seen on day 3, are the only real Outs on day 4.
    expect(await dayFacts(counts.c4)).toMatchObject({ found: 1, out_packs: 2 });
    expect(await dayFacts(counts.c5)).toMatchObject({ found: 3, new_packs: 0, out_packs: 0 });
    // Day 4 now holds box 0 (scanned), the evening pack and carton 0 (missed,
    // seen again on day 5). Box 1 and carton 1 are gone.
    const res = await stock(`?date=${await countDate(counts.c4)}`);
    expect(articleRow(res.body, fx.boxId)).toMatchObject({ packs: 2, qty: 200 });
    expect(articleRow(res.body, fx.cartonId)).toMatchObject({ packs: 1, qty: 10 });
    const held = await expectHeldMatchesStateRules();
    expect(held[await countDate(counts.c4)].map(([k]) => k).sort())
      .toEqual([fx.box[0], fx.evening[0], fx.carton[0]].sort());
  });

  test('an Employee sees the live page -- no past day (Stock Value), no rupees', async () => {
    const res = await stock('', asEmployee);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ live: true, days: [], sees: { past: false, value: false } });
    expect(res.body).not.toHaveProperty('totals');
    const past = await stock(`?date=${await countDate(counts.c4)}`, asEmployee);
    expect(past.status).toBe(403);
    expect(past.body.code).toBe('NO_PAGE_ACCESS');
  });

  test('the old pages, Counts, missed scans, the cross-check, sticker lists and history are gone', async () => {
    for (const path of ['/summary', '/value', '/keys', '/counts', `/counts/${counts.c4}`, `/counts/${counts.c4}/packs?list=out`,
      '/missed', `/missed/${counts.c2}`, '/cross-check', `/keys/${fx.box[1]}`]) {
      expect((await stock(path)).status).toBe(404);
    }
    expect((await asAdmin(request(app).get('/api/stock-status/in-hand'))).status).toBe(404);
  });

  test('a station token gets nowhere near /api/stock, nor does nobody', async () => {
    expect((await stock('', asStation)).status).toBe(401);
    expect((await request(app).get('/api/stock')).status).toBe(401);
  });

  test('the page carries no keys, live or past', async () => {
    const bodies = [(await stock('')).body, (await stock('', asEmployee)).body,
      (await stock(`?date=${await countDate(counts.c4)}`)).body];
    for (const b of bodies) {
      const body = JSON.stringify(b);
      expect(body).not.toMatch(/label_key/);
      for (const k of [...fx.box, ...fx.carton, ...fx.evening]) expect(body).not.toContain(k);
    }
  });
});

describe('Stock counts — day 6: packs move floors', () => {
  test('a pack found on another floor leaves the floor it was waited for on', async () => {
    // Box 0, and carton 0 (last seen on floor 2), both scanned on floor 1.
    // The evening pack, last seen on day 5, goes Out on day 6.
    const day6 = await scan(fx.floor1, [fx.box[0], fx.carton[0]]);
    counts.c6 = day6.body.count.id;
    expect(day6.body.results.map((r) => r.moved_from)).toEqual([null, fx.floor2Name]);
    const p6 = await expectProgressMatchesStateRules();
    expect(p6).toMatchObject({ scanned: 2, to_go: 1 });
    expect(p6.by_floor).toEqual([expect.objectContaining({ floor_id: fx.floor1, scanned: 2, to_go: 1 })]);
    await nextDayChecked();
    await expectHeldMatchesStateRules();
    // Box 1 and carton 1 went Out on day 4, not on the last count.
    const { body } = await stock('');
    expect(articleRow(body, fx.boxId)).toMatchObject({ packs: 1, out_packs: 1 });
    expect(articleRow(body, fx.cartonId)).toMatchObject({ packs: 1, out_packs: 0 });
    expect(articleRow(body, fx.cartonId).floors.map((f) => f.floor_id)).toEqual([fx.floor1]);

    // The batch list says how many of its keys were ever scanned -- for
    // reference only: box 0 and box 1, never box 2.
    const { rows } = await db.execute({ sql: 'SELECT batch_id FROM label_keys WHERE label_key = ?', args: [Number(fx.box[0])] });
    const batch = await asStation(request(app).get('/api/station/batches')).query({ id: Number(rows[0].batch_id) });
    expect(batch.body.rows[0]).toMatchObject({ key_count: 3, scanned_count: 2 });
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
    expect((await stock('')).body.scanned_today).toBe(5);
    expect((await scan(fx.floor1, [fx.box[0]])).body.scanned).toBe(5); // a repeat
    expect((await scan(fx.floor1, [fx.box[2]])).body.scanned).toBe(6);
    await expectTotalsMatchScans();
  });

  test('a finished day is given without its total, as before', async () => {
    const res = await today();
    expect(res.body.last_finished.id).toBe(counts.c6);
    expect(res.body.last_finished).not.toHaveProperty('scanned');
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
  const asked = async (fn) => {
    const spy = jest.spyOn(db, 'execute');
    try {
      await fn();
      return spy.mock.calls.map(([s]) => (typeof s === 'string' ? s : s.sql));
    } finally {
      spy.mockRestore();
    }
  };

  test('progress and the Stock page never touch a scan, live or past', async () => {
    const d = await countDate(counts.c4);
    for (const read of [() => today(), () => stock(''), () => stock(`?date=${d}`)]) {
      const sql = await asked(async () => expect((await read()).status).toBe(200));
      expect(sql.some((q) => /stock_daily/.test(q))).toBe(true);
      expect(sql.filter((q) => /stock_count_scans/.test(q))).toEqual([]);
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
