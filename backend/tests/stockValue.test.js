const fs = require('fs');
const path = require('path');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../app');
const { db } = require('./helpers/db');
const { differences } = require('../src/services/stockDaily.service');
const { RATE_MAX } = require('../src/services/stockRates.service');

// Stock value in rupees (migration 109): the rate card, floors in warehouses,
// and the Stock page's value (GET /api/stock). The rules under test:
//   A rate is rupees per the article's own unit, set by an Admin, every
//   change kept and dated -- the rate in force on day D is the newest dated on
//   or before D. A same-day change replaces that day's rate only.
//   A rate takes effect WHEN IT IS SAVED -- today, IST; a date sent with it is
//   ignored, so nothing is backdated (2026-12-22). Its save time is its
//   effective_at.
//   A rate is kept exactly as typed, any decimals, and a value is pieces x the
//   full rate, never rounded to paise (2026-12-22).
//   A pack's warehouse is its floor's. Value = pieces x rate in force. A never
//   scanned sticker is in no figure. No rate = packs counted, no value. A floor
//   with no warehouse is its own group, never dropped.
//   A past day holds every pack seen on or before it AND on or after it -- one
//   the scanner missed that day counts, in the warehouse it turned up in next
//   (2026-12-20).
//   Past days are for whoever holds Stock Value (111); rupees -- rates, values,
//   totals -- are Admin/Owner only, never sent to anyone else.
// Messages are asserted verbatim where src/utils/stockRates.js mirrors them.

let adminToken;
let employeeToken;
let stationToken;
let uidCounter = 0;
const uid = () => `${Date.now()}-${uidCounter++}`;

const PIN = '6842';
const OP = 'Mahesh';
const fx = {};

const asAdmin = (r) => r.set('Authorization', `Bearer ${adminToken}`);
const asEmployee = (r) => r.set('Authorization', `Bearer ${employeeToken}`);
const asStation = (r) => r.set('Authorization', `Bearer ${stationToken}`);

const scan = (floorId, keys) => asStation(request(app).post('/api/station/counts/today/scans'))
  .send({ operator: OP, floor_id: floorId, keys: keys.map(String) });
// `effective_date` is sent only to prove the server ignores it.
const upload = (rows, effective_date, as = asAdmin) => as(request(app).post('/api/stock-rates/bulk')).send({ rows, effective_date });
const putRate = (id, body) => asAdmin(request(app).put(`/api/stock-rates/${id}`)).send(body);
const value = (query = {}, as = asAdmin) => as(request(app).get('/api/stock')).query(query);

const insertId = async (sql, args) => Number((await db.execute({ sql, args })).rows[0].id);
const sqlDate = async (expr) => (await db.execute(`SELECT ${expr} AS d`)).rows[0].d;

// Whatever a test did, the saved summary (119) still agrees with the scans.
afterEach(async () => { expect(await differences(db)).toEqual([]); });

// Midnight: every count moves back one day (as in stockCount.test.js).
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

async function batchWithKeys({ articleId, packSize, labels }) {
  const draft = await asStation(request(app).post('/api/station/batches')).send({
    outbound_vendor_id: fx.vendorId, article_id: articleId, pack_size: packSize, label_count: labels, operator: OP,
  });
  expect(draft.status).toBe(201);
  const gen = await asStation(request(app).post(`/api/station/batches/${draft.body.id}/generate`)).send({ operator: OP });
  expect(gen.status).toBe(200);
  const { rows } = await db.execute({
    sql: 'SELECT label_key FROM label_keys WHERE batch_id = ? ORDER BY label_no', args: [draft.body.id],
  });
  return rows.map((r) => String(r.label_key));
}

// An article's figures in one warehouse: its floors there, added up.
const articlesOf = (body) => body.rows.flatMap((r) => r.articles || [r]);
function valueRow(body, warehouseId, articleId) {
  const a = articlesOf(body).find((r) => r.id === articleId);
  const here = (a?.floors || []).filter((f) => f.warehouse_id === warehouseId && f.packs > 0);
  if (!here.length) return undefined;
  const sum = (k) => here.reduce((n, f) => n + f[k], 0);
  return {
    packs: sum('packs'), qty: sum('qty'), unit: a.unit, warehouse_name: here[0].warehouse_name,
    rate: a.rate, rate_date: a.rate_date, value: a.rate == null ? null : sum('value'),
  };
}
const warehouseOf = (body, warehouseId) => body.warehouses.find((w) => w.warehouse_id === warehouseId);

beforeAll(async () => {
  const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
  adminToken = login.body.accessToken;

  const empUser = `sv-emp-${uid()}`;
  fx.employeeId = await insertId(
    'INSERT INTO users (name, username, email, password_hash, is_first_login) VALUES (?, ?, ?, ?, 0) RETURNING id',
    ['SV Employee', empUser, `${empUser}@x.com`, bcrypt.hashSync('Employee#Pass1', 4)],
  );
  await db.execute({ sql: "INSERT INTO user_roles (user_id, role) VALUES (?, 'Employee')", args: [fx.employeeId] });
  employeeToken = (await request(app).post('/api/auth/login').send({ username: empUser, password: 'Employee#Pass1' })).body.accessToken;

  const tag = uid();
  fx.tag = tag;
  fx.panchal = Number((await db.execute("SELECT id FROM warehouses WHERE code = 'PCL'")).rows[0].id);
  fx.swastik = await insertId('INSERT INTO warehouses (name, code) VALUES (?, ?) RETURNING id', [`SV Swastik ${tag}`, `SV${uidCounter}${Date.now() % 100000}`]);

  fx.socksName = `SV Socks ${tag}`;
  fx.boxName = `SV Box ${tag}`;
  fx.noRateName = `SV Tape ${tag}`;
  const article = (item, um) => insertId(
    "INSERT INTO packaging_raw_materials (category, item_name, variant, unit_metric) VALUES ('Packaging', ?, '', ?) RETURNING id",
    [item, um],
  );
  fx.socksId = await article(fx.socksName, 'doz');
  fx.boxId = await article(fx.boxName, 'pcs');
  fx.noRateId = await article(fx.noRateName, 'pcs');
  fx.vendorId = await insertId('INSERT INTO outbound_vendors (name) VALUES (?) RETURNING id', [`SV Vendor ${tag}`]);
  for (const item of [fx.socksName, fx.boxName, fx.noRateName]) {
    await db.execute({
      sql: "INSERT INTO outbound_vendor_articles (vendor_id, category, item_name, variant) VALUES (?, 'Packaging', ?, NULL)",
      args: [fx.vendorId, item],
    });
  }

  // Floors by SQL: one in each warehouse, and one with none (as the 109
  // backfill leaves a floor it cannot place).
  fx.floorA = await insertId('INSERT INTO floors (name, warehouse_id) VALUES (?, ?) RETURNING id', [`SV Panchal Ground ${tag}`, fx.panchal]);
  fx.floorB = await insertId('INSERT INTO floors (name, warehouse_id) VALUES (?, ?) RETURNING id', [`SV Swastik First ${tag}`, fx.swastik]);
  fx.floorNone = await insertId('INSERT INTO floors (name) VALUES (?) RETURNING id', [`SV Loose ${tag}`]);

  await cleanStock();
  await db.execute('UPDATE barcode_station_settings SET pin_hash = NULL, pin_version = 0, failed_attempts = 0, locked_until = NULL WHERE id = 1');
  expect((await asAdmin(request(app).put('/api/configurations/barcode-station')).send({ pin: PIN })).status).toBe(200);
  stationToken = (await request(app).post('/api/station/session').send({ pin: PIN })).body.token;

  fx.today = await sqlDate("date('now', '+5 hours', '+30 minutes')");
  fx.yesterday = await sqlDate("date('now', '+5 hours', '+30 minutes', '-1 day')");
  fx.tomorrow = await sqlDate("date('now', '+5 hours', '+30 minutes', '+1 day')");

  // Socks: 3 packs of 5 dozen. Boxes: 2 packs of 100 pcs. Tape: 1 pack of 10.
  fx.socks = await batchWithKeys({ articleId: fx.socksId, packSize: 5, labels: 3 });
  fx.box = await batchWithKeys({ articleId: fx.boxId, packSize: 100, labels: 2 });
  fx.tape = await batchWithKeys({ articleId: fx.noRateId, packSize: 10, labels: 1 });
});

afterAll(async () => {
  await cleanStock();
  await db.execute('UPDATE barcode_station_settings SET pin_hash = NULL, pin_version = 0, failed_attempts = 0, locked_until = NULL WHERE id = 1');
  await db.execute({ sql: 'DELETE FROM article_rates WHERE article_id IN (?, ?, ?)', args: [fx.socksId, fx.boxId, fx.noRateId] });
  await db.execute({ sql: 'DELETE FROM outbound_vendor_articles WHERE vendor_id = ?', args: [fx.vendorId] });
  await db.execute({ sql: 'DELETE FROM outbound_vendors WHERE id = ?', args: [fx.vendorId] });
  await db.execute({ sql: 'DELETE FROM packaging_raw_materials WHERE id IN (?, ?, ?)', args: [fx.socksId, fx.boxId, fx.noRateId] });
  await db.execute("DELETE FROM floors WHERE name LIKE 'SV %'");
  await db.execute({ sql: 'DELETE FROM warehouses WHERE id = ?', args: [fx.swastik] });
  for (const id of [fx.employeeId, fx.viewerId].filter(Boolean)) {
    await db.execute({ sql: 'DELETE FROM user_roles WHERE user_id = ?', args: [id] });
    await db.execute({ sql: 'DELETE FROM users WHERE id = ?', args: [id] });
  }
  if (fx.viewerRole) {
    await db.execute({ sql: 'DELETE FROM user_roles WHERE role = ?', args: [fx.viewerRole] });
    await db.execute({ sql: 'DELETE FROM role_permissions WHERE role = ?', args: [fx.viewerRole] });
    await db.execute({ sql: 'DELETE FROM roles WHERE name = ?', args: [fx.viewerRole] });
  }
});

describe('Stock rates — the rate card', () => {
  test('only Admin/Owner: Employee 403, nobody 401, station token 401', async () => {
    expect((await asEmployee(request(app).get('/api/stock-rates'))).status).toBe(403);
    expect((await upload([{ category: 'Packaging', item_name: fx.boxName, rate: 1 }], undefined, asEmployee)).status).toBe(403);
    expect((await request(app).get('/api/stock-rates')).status).toBe(401);
    expect((await asStation(request(app).get('/api/stock-rates'))).status).toBe(401);
  });

  test("upload: today's, whatever date is sent; rows match ignoring case and spacing, bad rows are skipped with a reason", async () => {
    // Yesterday's socks rate. Nothing in the API can backdate a rate any more,
    // so it goes in by SQL, as a rate saved yesterday would have.
    await db.execute({
      sql: "INSERT INTO article_rates (article_id, rate, effective_date, created_at) VALUES (?, 200, ?, datetime('now', '-1 day'))",
      args: [fx.socksId, fx.yesterday],
    });

    const res = await upload([
      { category: ' packaging ', item_name: fx.socksName.toUpperCase(), variant: '', unit_metric: 'DOZ', rate: '240' },
      { category: 'Packaging', item_name: 'Not a real article', rate: 5 },
      { category: 'Packaging', item_name: fx.boxName, unit_metric: 'doz', rate: 2 },
      { category: 'Packaging', item_name: fx.boxName, rate: '-1' },
      { category: 'Packaging', item_name: fx.boxName, rate: String(RATE_MAX + 1) },
      { category: 'Packaging', item_name: fx.noRateName, rate: '' },
      { category: 'Packaging', item_name: fx.socksName, rate: 210 },
    ], fx.yesterday);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ inserted: 1, updated: 0, effective_date: fx.today });
    expect(res.body.skipped).toEqual([
      { row: 3, reason: 'Article not in the catalog' },
      { row: 4, reason: 'Unit is pcs in the catalog' },
      { row: 5, reason: 'Rate must be a number >= 0' },
      { row: 6, reason: `Rate cannot be more than ${RATE_MAX}` },
      { row: 7, reason: 'No rate' },
      { row: 8, reason: 'Same article as row 2' },
    ]);
    const { rows } = await db.execute(`SELECT description FROM audit_logs WHERE action_type = 'STOCK_RATES_UPLOAD' ORDER BY id DESC LIMIT 1`);
    expect(rows[0].description).toBe(`Stock rates for ${fx.today}: +1 new, ~0 replaced, !6 skipped`);
  });

  test("a same-day upload replaces today's rate and keeps yesterday's", async () => {
    const first = await upload([
      { category: 'Packaging', item_name: fx.socksName, rate: 245 },
      { category: 'Packaging', item_name: fx.boxName, unit_metric: 'pcs', rate: 2.5 },
    ]);
    expect(first.body).toMatchObject({ inserted: 1, updated: 1, effective_date: fx.today, skipped: [] });
    const again = await upload([{ category: 'Packaging', item_name: fx.socksName, rate: 250 }]);
    expect(again.body).toMatchObject({ inserted: 0, updated: 1, effective_date: fx.today });

    const hist = await asAdmin(request(app).get(`/api/stock-rates/${fx.socksId}/history`));
    expect(hist.status).toBe(200);
    expect(hist.body.rows.map((r) => [r.effective_date, r.rate])).toEqual([[fx.today, 250], [fx.yesterday, 200]]);
    // Each took effect when it was saved, on its own day.
    expect(hist.body.rows.every((r) => r.effective_at === r.set_at)).toBe(true);
  });

  test('the list shows every stickered or rated article with the rate in force today, and when it took effect', async () => {
    const res = await asAdmin(request(app).get('/api/stock-rates'));
    expect(res.status).toBe(200);
    const by = Object.fromEntries(res.body.rows.map((r) => [r.article_id, r]));
    expect(by[fx.socksId]).toMatchObject({ rate: 250, effective_date: fx.today, unit_metric: 'doz', stickered: true });
    expect(by[fx.socksId].effective_at).toBe(by[fx.socksId].rate_set_at);
    expect(by[fx.socksId].effective_at).toEqual(expect.any(String));
    expect(by[fx.boxId]).toMatchObject({ rate: 2.5, effective_date: fx.today });
    expect(by[fx.noRateId]).toMatchObject({ rate: null, effective_date: null, effective_at: null, stickered: true });
  });

  test('a date sent with a rate is ignored -- tomorrow, yesterday or garbage, it is today', async () => {
    for (const d of [fx.tomorrow, fx.yesterday, '16-12-2026']) {
      const res = await upload([{ category: 'Packaging', item_name: fx.socksName, rate: 250 }], d);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ inserted: 0, updated: 1, effective_date: fx.today });
    }
    expect((await upload([])).status).toBe(400);
  });

  test('an older rate backdated by hand has no effective_at -- only its day is known', async () => {
    const twoDaysAgo = await sqlDate("date('now', '+5 hours', '+30 minutes', '-2 days')");
    await db.execute({
      sql: 'INSERT INTO article_rates (article_id, rate, effective_date) VALUES (?, 1, ?)', args: [fx.noRateId, twoDaysAgo],
    });
    const hist = await asAdmin(request(app).get(`/api/stock-rates/${fx.noRateId}/history`));
    expect(hist.body.rows).toEqual([expect.objectContaining({ effective_date: twoDaysAgo, effective_at: null, rate: 1 })]);
    await db.execute({ sql: 'DELETE FROM article_rates WHERE article_id = ?', args: [fx.noRateId] });
  });

  test('one rate by hand: today, any decimals, validated with the mirrored messages, audited with the old value', async () => {
    expect((await putRate(fx.boxId, {})).body.message).toBe('Rate is required');
    expect((await putRate(fx.boxId, { rate: 'abc' })).body.message).toBe('Rate must be a number >= 0');
    expect((await putRate(fx.boxId, { rate: RATE_MAX + 1 })).body.message).toBe(`Rate cannot be more than ${RATE_MAX}`);
    expect((await putRate(999999, { rate: 1 })).status).toBe(404);

    const ok = await putRate(fx.boxId, { rate: '2.75', effective_date: fx.yesterday });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ article_id: fx.boxId, rate: 2.75, effective_date: fx.today });
    const { rows } = await db.execute(`SELECT changes FROM audit_logs WHERE action_type = 'STOCK_RATE_UPDATE' ORDER BY id DESC LIMIT 1`);
    expect(JSON.parse(rows[0].changes)).toEqual([{ field: 'rate', old: 2.5, new: 2.75 }]);

    // No decimal limit: kept exactly as typed.
    const fine = await putRate(fx.boxId, { rate: '0.0825' });
    expect(fine.status).toBe(200);
    expect(fine.body.rate).toBe(0.0825);
    const listed = (await asAdmin(request(app).get('/api/stock-rates'))).body.rows.find((r) => r.article_id === fx.boxId);
    expect(listed.rate).toBe(0.0825);

    // Back to 2.5 for the value tests below.
    expect((await putRate(fx.boxId, { rate: 2.5 })).status).toBe(200);
  });

  test('an article with rates cannot be deleted from the catalog', async () => {
    const extra = await insertId(
      "INSERT INTO packaging_raw_materials (category, item_name, variant, unit_metric) VALUES ('Packaging', ?, '', 'pcs') RETURNING id",
      [`SV Rated only ${fx.tag}`],
    );
    await upload([{ category: 'Packaging', item_name: `SV Rated only ${fx.tag}`, rate: 1 }]);
    const res = await asAdmin(request(app).delete(`/api/packaging-raw-materials/${extra}`));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(`Cannot delete "Packaging / SV Rated only ${fx.tag}" — it has stock rates.`);
    await db.execute({ sql: 'DELETE FROM article_rates WHERE article_id = ?', args: [extra] });
    expect((await asAdmin(request(app).delete(`/api/packaging-raw-materials/${extra}`))).status).toBe(200);
  });
});

describe('Floors belong to a warehouse', () => {
  const floors = () => asAdmin(request(app).get('/api/configurations/floors'));

  test('a new floor needs an active warehouse, and the list names it', async () => {
    const none = await asAdmin(request(app).post('/api/configurations/floors')).send({ name: `SV New ${fx.tag}` });
    expect(none.status).toBe(400);
    expect(none.body.message).toBe('Warehouse is required');
    const bad = await asAdmin(request(app).post('/api/configurations/floors')).send({ name: `SV New ${fx.tag}`, warehouse_id: 999999 });
    expect(bad.body.message).toBe('Warehouse is required');

    const ok = await asAdmin(request(app).post('/api/configurations/floors')).send({ name: `SV New ${fx.tag}`, warehouse_id: fx.swastik });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ warehouse_id: fx.swastik, warehouse_name: `SV Swastik ${fx.tag}` });
    const listed = (await floors()).body.find((f) => f.id === fx.floorA);
    expect(listed).toMatchObject({ warehouse_id: fx.panchal, warehouse_name: 'Panchal' });
  });

  test('an active floor cannot be left without one -- but an inactive floor may', async () => {
    const rename = await asAdmin(request(app).patch(`/api/configurations/floors/${fx.floorNone}`)).send({ name: `SV Loose renamed ${fx.tag}` });
    expect(rename.status).toBe(400);
    expect(rename.body.message).toBe('Warehouse is required');
    const extra = await insertId('INSERT INTO floors (name) VALUES (?) RETURNING id', [`SV Old ${fx.tag}`]);
    expect((await asAdmin(request(app).patch(`/api/configurations/floors/${extra}`)).send({ is_active: false })).status).toBe(200);
    const moved = await asAdmin(request(app).patch(`/api/configurations/floors/${extra}`)).send({ warehouse_id: fx.panchal });
    expect(moved.body).toMatchObject({ warehouse_id: fx.panchal, warehouse_name: 'Panchal' });
  });

  test("109's backfill places a floor by the first word of its name", async () => {
    const sql = fs.readFileSync(path.join(__dirname, '../src/migrations/109_stock_rates_and_floor_warehouse.sql'), 'utf8');
    const updates = sql.split(';').map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter((s) => /^UPDATE floors/.test(s));
    expect(updates).toHaveLength(2);
    const f = await insertId('INSERT INTO floors (name) VALUES (?) RETURNING id', [`Panchal SV Mezzanine ${fx.tag}`]);
    for (const u of updates) await db.execute(u);
    const { rows } = await db.execute({ sql: 'SELECT warehouse_id FROM floors WHERE id = ?', args: [f] });
    expect(Number(rows[0].warehouse_id)).toBe(fx.panchal);
    await db.execute({ sql: 'DELETE FROM floors WHERE id = ?', args: [f] });
  });
});

describe('Stock value', () => {
  test('an Employee sees stock but no rupee and no past day; a station token nothing', async () => {
    const res = await value({}, asEmployee);
    expect(res.status).toBe(200);
    expect(res.body.sees).toMatchObject({ past: false, value: false });
    expect((await value({ date: fx.yesterday }, asEmployee)).status).toBe(403);
    expect((await value({}, asStation)).status).toBe(401);
  });

  test('before any scan nothing is in stock -- stickers alone are worth nothing', async () => {
    const res = await value();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: fx.today, live: true, days: [], warehouses: [], sees: { past: true, value: true } });
    expect(articlesOf(res.body).filter((r) => r.packs > 0)).toEqual([]);
    expect(res.body.totals).toEqual({ packs: 0, value: 0, missing_rate_articles: 0, missing_rate_packs: 0 });
  });

  test('live: per warehouse and article, at the rate in force today', async () => {
    // Day 1: socks 0 and 1 in Panchal, box 0 in Swastik, the tape on a floor
    // with no warehouse. Socks 2 and box 1 are not scanned.
    await scan(fx.floorA, [fx.socks[0], fx.socks[1]]);
    await scan(fx.floorB, [fx.box[0]]);
    await scan(fx.floorNone, [fx.tape[0]]);
    await nextDay();
    // Today: socks 0 turns up in Swastik, box 1 is scanned for the first time
    // in Panchal. Socks 2 has still never been scanned -- in no figure.
    await scan(fx.floorB, [fx.socks[0]]);
    await scan(fx.floorA, [fx.box[1]]);

    const res = await value();
    expect(res.status).toBe(200);
    // Socks 5 doz x 250 = 1250. Box 100 pcs x 2.5 = 250.
    expect(valueRow(res.body, fx.panchal, fx.socksId)).toMatchObject({
      packs: 1, qty: 5, unit: 'doz', rate: 250, rate_date: fx.today, value: 1250, warehouse_name: 'Panchal',
    });
    expect(valueRow(res.body, fx.panchal, fx.boxId)).toMatchObject({ packs: 1, qty: 100, rate: 2.5, value: 250 });
    expect(valueRow(res.body, fx.swastik, fx.socksId)).toMatchObject({ packs: 1, qty: 5, value: 1250 });
    expect(valueRow(res.body, fx.swastik, fx.boxId)).toMatchObject({ packs: 1, value: 250 });
    // No rate: counted, not valued. No warehouse: its own group.
    expect(valueRow(res.body, null, fx.noRateId)).toMatchObject({ packs: 1, qty: 10, rate: null, value: null, warehouse_name: null });

    expect(warehouseOf(res.body, fx.panchal)).toMatchObject({ packs: 2, value: 1500, warehouse_name: 'Panchal' });
    expect(warehouseOf(res.body, fx.swastik)).toMatchObject({ packs: 2, value: 1500 });
    expect(warehouseOf(res.body, null)).toMatchObject({ packs: 1, value: 0 });
    expect(res.body.warehouses[res.body.warehouses.length - 1].warehouse_id).toBeNull(); // listed last
    expect(res.body.totals).toEqual({ packs: 5, value: 3000, missing_rate_articles: 1, missing_rate_packs: 1 });
  });

  test("a past count day: that day's packs, where they were scanned, at that day's rates", async () => {
    const res = await value({ date: fx.yesterday });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: fx.yesterday, live: false });
    // Yesterday socks were 200 a dozen, and boxes had no rate yet.
    expect(valueRow(res.body, fx.panchal, fx.socksId)).toMatchObject({ packs: 2, qty: 10, rate: 200, rate_date: fx.yesterday, value: 2000 });
    expect(valueRow(res.body, fx.swastik, fx.boxId)).toMatchObject({ packs: 1, rate: null, value: null });
    expect(res.body.totals).toEqual({ packs: 4, value: 2000, missing_rate_articles: 2, missing_rate_packs: 2 });
  });

  test('date validation: a real date, not in the future, and a day with a count', async () => {
    expect((await value({ date: 'yesterday' })).body.message).toBe('date must be a valid date (YYYY-MM-DD)');
    expect((await value({ date: fx.tomorrow })).body.message).toBe('date cannot be in the future');
    const none = await value({ date: '2001-01-01' });
    expect(none.status).toBe(400);
    expect(none.body.message).toBe('No count on that day');
  });

  test('a pack missed on a day but seen before and after it counts that day -- where it turned up next', async () => {
    // Midnight: day 1 is now two days ago, and today's scans (socks 0 in
    // Swastik, box 1 in Panchal) are yesterday's -- day 2. Day 2 missed
    // socks 1 (Panchal on day 1), box 0 (Swastik on day 1) and the tape.
    await nextDay();
    fx.twoDaysAgo = await sqlDate("date('now', '+5 hours', '+30 minutes', '-2 days')");
    const before = await value({ date: fx.yesterday });
    expect(before.body.days).toEqual([fx.yesterday, fx.twoDaysAgo]);
    expect(valueRow(before.body, fx.swastik, fx.socksId)).toMatchObject({ packs: 1 });
    expect(valueRow(before.body, fx.panchal, fx.boxId)).toMatchObject({ packs: 1 });
    expect(before.body.totals.packs).toBe(2);

    // Today socks 1 turns up in SWASTIK and box 0 in PANCHAL -- each the other
    // warehouse from where day 1 saw it. The tape never turns up.
    await scan(fx.floorB, [fx.socks[1]]);
    await scan(fx.floorA, [fx.box[0]]);
    const after = await value({ date: fx.yesterday });
    expect(after.status).toBe(200);
    // Day 2 holds them now, where they turned up next. Socks at day 2's rate
    // (200 a dozen, uploaded yesterday); boxes had no rate yet.
    expect(valueRow(after.body, fx.swastik, fx.socksId)).toMatchObject({ packs: 2, qty: 10, rate: 200, value: 2000 });
    expect(valueRow(after.body, fx.panchal, fx.socksId)).toBeUndefined();
    expect(valueRow(after.body, fx.panchal, fx.boxId)).toMatchObject({ packs: 2, qty: 200, rate: null, value: null });
    expect(valueRow(after.body, fx.swastik, fx.boxId)).toBeUndefined();
    // The tape, last seen on day 1, went Out on day 2.
    expect(valueRow(after.body, null, fx.noRateId)).toBeUndefined();
    expect(after.body.totals).toEqual({ packs: 4, value: 2000, missing_rate_articles: 1, missing_rate_packs: 2 });

    // Day 1 is unchanged: what was scanned on it, where it was scanned.
    const day1 = await value({ date: fx.twoDaysAgo });
    expect(valueRow(day1.body, fx.panchal, fx.socksId)).toMatchObject({ packs: 2 });
    expect(valueRow(day1.body, fx.swastik, fx.boxId)).toMatchObject({ packs: 1 });
    expect(valueRow(day1.body, null, fx.noRateId)).toMatchObject({ packs: 1 });
  });

  test('a role given Stock Value sees packs and quantity -- never a rupee', async () => {
    fx.viewerRole = `SV Viewer ${uidCounter++}`;
    const made = await asAdmin(request(app).post('/api/roles')).send({ name: fx.viewerRole });
    expect(made.status).toBe(201);
    const set = await asAdmin(request(app).put(`/api/roles/${made.body.id}/permissions`)).send({ pages: { stock_value: 'view' } });
    expect(set.status).toBe(200);
    const username = `sv-viewer-${uid()}`;
    fx.viewerId = await insertId(
      'INSERT INTO users (name, username, email, password_hash, is_first_login) VALUES (?, ?, ?, ?, 0) RETURNING id',
      ['SV Viewer', username, `${username}@x.com`, bcrypt.hashSync('Viewer#Pass1', 4)],
    );
    await db.execute({ sql: 'INSERT INTO user_roles (user_id, role) VALUES (?, ?)', args: [fx.viewerId, fx.viewerRole] });
    const token = (await request(app).post('/api/auth/login').send({ username, password: 'Viewer#Pass1' })).body.accessToken;
    const asViewer = (r) => r.set('Authorization', `Bearer ${token}`);

    for (const query of [{}, { date: fx.yesterday }]) {
      const [mine, admins] = await Promise.all([value(query, asViewer), value(query)]);
      expect(mine.status).toBe(200);
      expect(mine.body).toMatchObject({
        date: admins.body.date, live: admins.body.live, days: admins.body.days, sees: { past: true, need: false, value: false },
      });
      // Same packs and quantity, floor for floor -- minus the rupees.
      const bare = (body) => articlesOf(body).filter((a) => a.packs > 0)
        .map((a) => [a.id, a.packs, a.qty, a.floors.map((f) => [f.floor_id, f.packs, f.qty])]).sort((a, b) => a[0] - b[0]);
      expect(bare(mine.body)).toEqual(bare(admins.body));
      expect(mine.body.warehouses).toEqual(admins.body.warehouses.map((w) => ({ warehouse_id: w.warehouse_id, warehouse_name: w.warehouse_name })));
      const { sees: _s, ...rest } = mine.body;
      expect(JSON.stringify(rest)).not.toMatch(/"(rate|rate_date|value|totals|missing[a-z_]*|need|demand|pos)"/);
    }
    expect((await asViewer(request(app).get('/api/stock-rates'))).status).toBe(403);
  });

  test('exact maths: a value is pieces x the full rate, and totals add the exact values -- never rounded to paise', async () => {
    // Live now: socks 0 and 1 in Swastik (10 dozen), boxes 0 and 1 in Panchal
    // (200 pcs, at 2.5). Socks go to 12.3456 a dozen today.
    expect((await putRate(fx.socksId, { rate: '12.3456' })).status).toBe(200);
    const res = await value();
    expect(res.status).toBe(200);
    // 10 x 12.3456 = 123.456 -- rounded to paise it would be 123.46.
    expect(valueRow(res.body, fx.swastik, fx.socksId)).toMatchObject({ qty: 10, rate: 12.3456, value: 123.456 });
    expect(valueRow(res.body, fx.panchal, fx.boxId)).toMatchObject({ qty: 200, rate: 2.5, value: 500 });
    expect(warehouseOf(res.body, fx.swastik).value).toBe(123.456);
    expect(res.body.totals.value).toBe(623.456);
    // Yesterday keeps yesterday's rate.
    const past = await value({ date: fx.yesterday });
    expect(valueRow(past.body, fx.swastik, fx.socksId)).toMatchObject({ rate: 200, value: 2000 });
  });
});
