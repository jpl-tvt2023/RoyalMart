const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../app');
const { db } = require('./helpers/db');
const { stageHolder } = require('./helpers/stageParty');

// The RAMS integration (Tally -> RAMS -> ROMS): the tally-sync system user, the
// token gate, the references RAMS reads, and auto-fill -- Tally's numbers
// written as Tally prints them, compare-and-set on what RAMS read, under the
// same rules a person on the page is held to.

const TOKEN = 'test-integration-token-0123456789';
let token;
let courierId;
let tallySyncId;
let uidCounter = 0;
const uid = () => `${Date.now()}${uidCounter++}`;
// A unique invoice serial, so bill numbers never collide across tests.
let serial = 100;
const nextSerial = () => `${serial++}${String(Date.now()).slice(-4)}`;

const A = (r) => r.set('Authorization', `Bearer ${token}`);
const S = (r, t = TOKEN) => r.set('Authorization', `Bearer ${t}`);
const patchSummary = (poId, body) => A(request(app).patch(`/api/order-summary/${poId}`)).send(body);
const autofill = (items, extra = {}) => S(request(app).post('/api/integration/autofill')).send({ items, ...extra });
const one = async (item, extra) => {
  const res = await autofill([item], extra);
  expect(res.status).toBe(200);
  return res.body.results[0];
};
const poRow = async (poId) => (await db.execute({ sql: 'SELECT * FROM marketplace_pos WHERE po_id = ?', args: [poId] })).rows[0];
const lastAudit = async (actionType, where, arg) => (await db.execute({
  sql: `SELECT * FROM audit_logs WHERE action_type = ? AND ${where} = ? ORDER BY id DESC LIMIT 1`,
  args: [actionType, arg],
})).rows[0];

// A dispatched Blinkit PO of 5 units, billed with `bill` (or not billed).
async function shipped({ bill = null } = {}) {
  const created = await A(request(app).post('/api/marketplace-pos')).send({
    vendor: 'Blinkit', vendor_po_id: `INT-${uid()}`, po_date: '2026-09-01', city: 'Delhi',
    lines: [{ line_no: 1, item_code: 'ITEM-1', qty: 5 }],
  });
  expect(created.status).toBe(201);
  const poId = created.body.po_id;
  const closed = await patchSummary(poId, {
    status: 'Closed', dispatch_date: '2026-09-02', courier_id: courierId, tracking_id: `TRK${uid()}`,
    ...(bill ? { bill_no: bill, bill_date: '2026-09-02' } : {}),
  });
  expect(closed.status).toBe(200);
  return poId;
}

let savedToken;
beforeAll(async () => {
  savedToken = process.env.INTEGRATION_TOKEN;
  process.env.INTEGRATION_TOKEN = TOKEN;
  const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
  token = login.body.accessToken;
  await db.execute("INSERT OR IGNORE INTO vendors (name, is_active, has_parser) VALUES ('Blinkit', 1, 1)");
  const c = await A(request(app).post('/api/couriers')).send({ name: `Courier ${uid()}` });
  courierId = c.body.id;
  tallySyncId = Number((await db.execute("SELECT id FROM users WHERE username = 'tally-sync'")).rows[0].id);
});

afterAll(() => {
  if (savedToken === undefined) delete process.env.INTEGRATION_TOKEN;
  else process.env.INTEGRATION_TOKEN = savedToken;
});

describe("Builty Bill No keeps Tally's format", () => {
  test("a Tally invoice number with '/' is accepted as typed", async () => {
    const bill = `${nextSerial()}/RM/26-27`;
    const poId = await shipped({ bill });
    expect((await poRow(poId)).bill_no).toBe(bill);
  });

  test('anything but letters, digits, dashes and slashes is still refused', async () => {
    const poId = await shipped();
    const res = await patchSummary(poId, { bill_no: '607 RM', bill_date: '2026-09-02' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Bill no may contain only letters, digits, dashes and slashes');
  });

  test('the whole number is still unique across POs', async () => {
    const bill = `${nextSerial()}/RM/26-27`;
    const first = await shipped({ bill });
    const second = await shipped();
    const res = await patchSummary(second, { bill_no: bill, bill_date: '2026-09-02' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'bill_no_duplicate' });
    expect(res.body.conflicts[0].po_id).toBe(first);
  });
});

// A PO billed on several invoices: one bill no per line, each with its date.
describe('Builty: several bills on one PO', () => {
  const list = async (query) => (await A(request(app).get('/api/order-summary')).query({ page_size: 'all', ...query })).body.rows;

  test('a person can enter both, find the PO by either, and go back to one', async () => {
    const [a, b] = [`${nextSerial()}/RM/26-27`, `${nextSerial()}/RM/26-27`];
    const poId = await shipped({ bill: a });
    // Windows line ends, spaces and an empty line don't matter.
    const saved = await patchSummary(poId, { bill_no: `${a}\r\n ${b} \n`, bill_date: '2026-09-02\r\n2026-09-09\n' });
    expect(saved.status).toBe(200);
    expect(await poRow(poId)).toMatchObject({ bill_no: `${a}\n${b}`, bill_date: '2026-09-02\n2026-09-09' });
    for (const bill of [a, b]) expect((await list({ bill_no: bill })).map((r) => r.po_id)).toEqual([poId]);
    const audit = await lastAudit('ORDER_SUMMARY_UPDATE', 'entity_ref', poId);
    expect(audit.description).toContain(`bill_no=${a}, ${b}, bill_date=2026-09-02, 2026-09-09`);

    // Saving something else leaves the bills alone.
    expect((await patchSummary(poId, { note: 'two bills' })).status).toBe(200);
    expect((await poRow(poId)).bill_no).toBe(`${a}\n${b}`);

    expect((await patchSummary(poId, { bill_no: b, bill_date: '2026-09-09' })).status).toBe(200);
    expect(await poRow(poId)).toMatchObject({ bill_no: b, bill_date: '2026-09-09' });
    expect((await patchSummary(poId, { bill_no: null, bill_date: null })).status).toBe(200);
    expect(await poRow(poId)).toMatchObject({ bill_no: null, bill_date: null });
  });

  test('each number stays on one PO, whichever line it is on', async () => {
    const [a, b, c] = [1, 2, 3].map(() => `${nextSerial()}/RM/26-27`);
    const poId = await shipped();
    expect((await patchSummary(poId, { bill_no: `${a}\n${b}`, bill_date: '2026-09-02\n2026-09-09' })).status).toBe(200);
    const other = await shipped();
    for (const [bill_no, bill_date] of [[b, '2026-09-09'], [`${c}\n${a}`, '2026-09-02\n2026-09-02']]) {
      const res = await patchSummary(other, { bill_no, bill_date });
      const taken = bill_no === b ? b : a;
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ error: 'bill_no_duplicate', message: `Bill no "${taken}" is already used on PO ${poId}`, conflicts: [{ po_id: poId, bill: taken }] });
    }
    // Part of a number is not the number.
    const part = b.slice(1);
    expect((await patchSummary(other, { bill_no: part, bill_date: '2026-09-02' })).status).toBe(200);
    // Its own bills are no conflict when the PO is saved with one more.
    expect((await patchSummary(poId, { bill_no: `${a}\n${b}\n${c}`, bill_date: '2026-09-02\n2026-09-09\n2026-09-10' })).status).toBe(200);
  });

  test('two saves at the same moment cannot both take the number', async () => {
    const [a, b] = [`${nextSerial()}/RM/26-27`, `${nextSerial()}/RM/26-27`];
    const [one1, two] = [await shipped(), await shipped()];
    const res = await Promise.all([
      patchSummary(one1, { bill_no: b, bill_date: '2026-09-09' }),
      patchSummary(two, { bill_no: `${a}\n${b}`, bill_date: '2026-09-02\n2026-09-09' }),
    ]);
    expect(res.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1);
    const held = [await poRow(one1), await poRow(two)].filter((r) => String(r.bill_no || '').split('\n').includes(b));
    expect(held.length).toBeLessThanOrEqual(1);
  });

  test('every bill needs its own date', async () => {
    const [a, b] = [`${nextSerial()}/RM/26-27`, `${nextSerial()}/RM/26-27`];
    const poId = await shipped();
    const refused = async (body) => { const r = await patchSummary(poId, body); expect(r.status).toBe(400); return r.body.message; };
    expect(await refused({ bill_no: `${a}\n${b}`, bill_date: '2026-09-02' })).toBe('Each bill no needs its own bill date (2 bill nos, 1 date)');
    expect(await refused({ bill_no: `${a}\n${b}` })).toBe('Bill date is required when setting a bill no');
    expect(await refused({ bill_no: `${a}\n${b}`, bill_date: '2026-09-02\n09-09-2026' })).toBe('Invalid bill_date format (expected YYYY-MM-DD)');
    expect(await refused({ bill_no: `${a}\n${a}`, bill_date: '2026-09-02\n2026-09-09' })).toBe(`Bill no "${a}" is entered twice`);
    expect((await poRow(poId)).bill_no).toBeNull();
  });
});

describe('the tally-sync system user', () => {
  test('exists, as an Employee', async () => {
    const { rows } = await db.execute({ sql: 'SELECT role FROM user_roles WHERE user_id = ?', args: [tallySyncId] });
    expect(rows.map((r) => r.role)).toEqual(['Employee']);
  });

  test('can never sign in — not even after an Admin sets it a real password', async () => {
    const refused = await request(app).post('/api/auth/login').send({ username: 'tally-sync', password: 'anything' });
    expect(refused.status).toBe(401);
    expect(refused.body.message).toBe('This account cannot sign in');

    const before = (await db.execute({ sql: 'SELECT password_hash FROM users WHERE id = ?', args: [tallySyncId] })).rows[0].password_hash;
    await db.execute({ sql: 'UPDATE users SET password_hash = ? WHERE id = ?', args: [await bcrypt.hash('Known#Pass1', 4), tallySyncId] });
    try {
      const stillRefused = await request(app).post('/api/auth/login').send({ username: 'tally-sync', password: 'Known#Pass1' });
      expect(stillRefused.status).toBe(401);
      expect(stillRefused.body.accessToken).toBeUndefined();
    } finally {
      await db.execute({ sql: 'UPDATE users SET password_hash = ? WHERE id = ?', args: [before, tallySyncId] });
    }
  });
});

describe('the integration token gate', () => {
  test('no token configured: the integration is off (503)', async () => {
    delete process.env.INTEGRATION_TOKEN;
    try {
      const res = await S(request(app).get('/api/integration/refs/vendors'));
      expect(res.status).toBe(503);
    } finally {
      process.env.INTEGRATION_TOKEN = TOKEN;
    }
  });

  test('a missing or wrong token is refused, and so is a user login', async () => {
    expect((await request(app).get('/api/integration/refs/vendors')).status).toBe(401);
    expect((await S(request(app).get('/api/integration/refs/vendors'), 'wrong')).status).toBe(401);
    expect((await A(request(app).get('/api/integration/refs/vendors'))).status).toBe(401);
  });

  test('the right token gets in', async () => {
    expect((await S(request(app).get('/api/integration/refs/vendors'))).status).toBe(200);
  });
});

describe('GET /api/integration/refs/:resource', () => {
  test('pages a reference in the house envelope, on a stable order', async () => {
    await shipped();
    await shipped();
    const page1 = await S(request(app).get('/api/integration/refs/pos')).query({ page: 1, page_size: 1 });
    const page2 = await S(request(app).get('/api/integration/refs/pos')).query({ page: 2, page_size: 1 });
    expect(page1.status).toBe(200);
    expect(page1.body).toMatchObject({ page: 1, page_size: 1 });
    expect(page1.body.total).toBeGreaterThanOrEqual(2);
    expect(page1.body.rows[0].po_id < page2.body.rows[0].po_id).toBe(true);
    expect(Object.keys(page1.body.rows[0])).toEqual(expect.arrayContaining(['po_id', 'vendor', 'vendor_po_id', 'bill_no', 'bill_date', 'status']));
  });

  test('lines carry the SKU the vendor mapping gives, and page size is capped', async () => {
    const res = await S(request(app).get('/api/integration/refs/lines')).query({ page_size: 5000 });
    expect(res.status).toBe(200);
    expect(res.body.page_size).toBe(1000);
    expect(Object.keys(res.body.rows[0])).toEqual(['po_id', 'line_no', 'item_code', 'qty', 'sku_code', 'rate', 'gst_pct']);
  });

  test('every reference RAMS reads is served, and nothing else', async () => {
    for (const r of ['vendors', 'products', 'vendor-codes', 'pos', 'lines', 'rtv', 'purchase-receipts', 'purchase-challans']) {
      expect((await S(request(app).get(`/api/integration/refs/${r}`))).status).toBe(200);
    }
    expect((await S(request(app).get('/api/integration/refs/users'))).status).toBe(404);
  });
});

// RAMS Purchase Reports reads what was bought (receipts) and what was handed
// on between stages (challans), to check each bill and have it approved. Both
// are read-only, and leave out what nobody bills against.
describe('GET /api/integration/refs: purchase receipts and challans', () => {
  const FABRIC = { category: 'Raw Material', item_name: 'Handkerchief - Bundle Fabric' };
  const CAPS = { category: 'Raw Material', item_name: 'Caps' };
  let adminId;
  let panchalId;
  let poId;
  let capsLine;
  let fabricLine;

  // Every row of a reference, across pages, so a busy shared test DB cannot
  // push this suite's rows off the first page.
  async function allRows(resource) {
    const rows = [];
    for (let page = 1; ; page++) {
      const res = await S(request(app).get(`/api/integration/refs/${resource}`)).query({ page, page_size: 1000 });
      expect(res.status).toBe(200);
      rows.push(...res.body.rows);
      if (rows.length >= res.body.total || res.body.rows.length === 0) return rows;
    }
  }
  const receipt = (lineId, body) =>
    A(request(app).post(`/api/outbound-pos/${poId}/lines/${lineId}/receipts`)).send(body);
  const challan = (body) => A(request(app).post('/api/stitching')).send({
    parent_src: 'receipt', party_name: 'Dyeing House', challan_type: 'Fresh', challan_no: `CH-${uid()}`, ...body,
  });

  beforeAll(async () => {
    const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
    adminId = login.body.user.id;
    // A receipt that is checked over at a warehouse names a Warehouse POC.
    await db.execute({ sql: "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'Warehouse_POC')", args: [adminId] });
    panchalId = Number((await db.execute("SELECT id FROM warehouses WHERE name = 'Panchal'")).rows[0].id);
    const vendor = await A(request(app).post('/api/outbound-vendors')).send({ name: `Purchase Vend ${uid()}`, articles: [CAPS, FABRIC] });
    expect(vendor.status).toBe(201);
    const po = await A(request(app).post('/api/outbound-pos')).send({
      vendor_id: vendor.body.id, po_date: '2026-09-05',
      lines: [{ line_no: 1, ...CAPS, qty: 100, rate: 10 }, { line_no: 2, ...FABRIC, qty: 1000, rate: 50 }],
    });
    expect(po.status).toBe(201);
    poId = po.body.id;
    const detail = await A(request(app).get(`/api/outbound-pos/${poId}`));
    capsLine = detail.body.lines.find((l) => l.item_name === CAPS.item_name).id;
    fabricLine = detail.body.lines.find((l) => l.item_name === FABRIC.item_name).id;
  });

  afterAll(async () => {
    // stitching_entries holds foreign keys into the receipts other suites clear.
    await db.execute('DELETE FROM stitching_entries');
  });

  test('a receipt carries its bill, rate, quantity, Incoming No and which page it belongs on', async () => {
    const incoming = uid();
    const caps = await receipt(capsLine, {
      received_qty: 40, received_rate: 10.5, bill_no: `B-${uid()}`, checked_by: adminId, warehouse_id: panchalId, incoming_no: incoming,
    });
    expect(caps.status).toBe(201);
    const fabric = await receipt(fabricLine, {
      received_qty: 7, received_rate: 50, bill_no: `B-${uid()}`, checked_by: adminId,
      qty_in_metres: 100, incoming_no: uid(), incoming_stage: 'Processing',
      stage_party_name: (await stageHolder()).name,
    });
    expect(fabric.status).toBe(201);

    const rows = await allRows('purchase-receipts');
    const c = rows.find((r) => r.id === caps.body.id);
    expect(c).toMatchObject({
      po_id: poId, line_id: capsLine, item_name: 'Caps', received_qty: 40, received_rate: 10.5, po_rate: 10,
      incoming_no: incoming, incoming_prefix: null, warehouse_name: 'Panchal', goes_to_stitching: 0,
    });
    expect(c.vendor_name).toMatch(/^Purchase Vend /);
    expect(c.bill_no).toMatch(/^B-/);
    expect(Object.keys(c)).toEqual(expect.arrayContaining(['company_id', 'company_name', 'unit_metric', 'variant', 'created_at', 'updated_at']));

    const f = rows.find((r) => r.id === fabric.body.id);
    expect(f).toMatchObject({ goes_to_stitching: 1, stage: 'Processing', incoming_prefix: 'PRC', warehouse_name: null });
    // The Incoming No as ROMS prints it (115): the Stage Party's code, then the number.
    expect(f.incoming_label).toBe(`${(await stageHolder()).code}-${f.incoming_no}`);
    // The metres counted when the fabric was booked in, for RAMS's bill check to compare.
    expect(f.qty_in_metres).toBe(100);
    expect(c.qty_in_metres).toBeNull();
  });

  // 2026-12-27: unticking an article (Handkerchief in doz) leaves its lots on
  // the Stitching page, so RAMS keeps them on its Stitching page too.
  test('a receipt booked with a stage stays on the Stitching page after its article is unticked', async () => {
    const lot = await receipt(fabricLine, {
      received_qty: 7, received_rate: 50, bill_no: `B-${uid()}`, checked_by: adminId,
      qty_in_metres: 100, incoming_no: uid(), incoming_stage: 'Processing',
      stage_party_name: (await stageHolder()).name,
    });
    expect(lot.status).toBe(201);
    const { rows: unticked } = await db.execute({
      sql: `UPDATE outbound_products SET goes_to_stitching = 0
             WHERE category = ? AND item_name = ? AND goes_to_stitching = 1 RETURNING id`,
      args: [FABRIC.category, FABRIC.item_name],
    });
    expect(unticked.length).toBeGreaterThan(0);
    try {
      const row = (await allRows('purchase-receipts')).find((r) => r.id === lot.body.id);
      expect(row).toMatchObject({ goes_to_stitching: 1, stage: 'Processing' });
    } finally {
      for (const { id } of unticked) {
        await db.execute({ sql: 'UPDATE outbound_products SET goes_to_stitching = 1 WHERE id = ?', args: [id] });
      }
    }
  });

  test('a deleted receipt is left out', async () => {
    const res = await receipt(capsLine, {
      received_qty: 1, received_rate: 10, bill_no: `B-${uid()}`, checked_by: adminId, warehouse_id: panchalId,
    });
    expect(res.status).toBe(201);
    expect((await A(request(app).delete(`/api/outbound-pos/${poId}/lines/${capsLine}/receipts/${res.body.id}`))).status).toBe(200);
    expect((await allRows('purchase-receipts')).find((r) => r.id === res.body.id)).toBeUndefined();
  });

  test('a challan carries the stage it left, its rate and unit, and the origin PO and article', async () => {
    const lot = await receipt(fabricLine, {
      received_qty: 7, received_rate: 50, bill_no: `B-${uid()}`, checked_by: adminId,
      qty_in_metres: 100, incoming_no: uid(), incoming_stage: 'Processing',
      stage_party_name: (await stageHolder()).name,
    });
    const sent = await challan({ parent_id: lot.body.id, sent_qty: 60, received_qty: 58, received_dozens: 58, process_rate: 7 });
    expect(sent.status).toBe(201);

    const row = (await allRows('purchase-challans')).find((r) => r.id === sent.body.id);
    expect(row).toMatchObject({
      party_name: 'Dyeing House', from_stage: 'Processing', to_stage: 'Stitching', parent_src: 'receipt', parent_id: lot.body.id,
      origin_receipt_id: lot.body.id, po_id: poId, item_name: FABRIC.item_name,
      sent_qty: 60, received_qty: 58, received_dozens: 58, process_rate: 7, rate_unit: 'metre', incoming_prefix: 'STC',
    });
    // Nobody named at Stitching yet, so the stage prefix stands in ahead of the
    // OG. And the challan named Dyeing House as its sender, which makes Dyeing
    // House the receipt's holder (the sender model) -- a party with no Inc No
    // code, so the OG itself prints with the stage prefix too.
    expect(row.incoming_label).toBe(`STC / PRC-${row.incoming_no}`);
    expect(row.challan_no).toMatch(/^CH-/);
  });

  test('write-offs and withdrawn challans are left out', async () => {
    const lot = await receipt(fabricLine, {
      received_qty: 7, received_rate: 50, bill_no: `B-${uid()}`, checked_by: adminId,
      qty_in_metres: 100, incoming_no: uid(), incoming_stage: 'Processing',
      stage_party_name: (await stageHolder()).name,
    });
    const off = await A(request(app).post('/api/stitching/write-off')).send({
      parent_src: 'receipt', parent_id: lot.body.id, qty: 5, reason: 'water damage',
    });
    expect(off.status).toBe(201);
    const wrong = await challan({ parent_id: lot.body.id, sent_qty: 10, received_qty: 10, received_dozens: 10, process_rate: 7 });
    expect(wrong.status).toBe(201);
    expect((await A(request(app).post(`/api/stitching/${wrong.body.id}/remove`)).send({ reason: 'wrong PO' })).status).toBe(200);

    const ids = (await allRows('purchase-challans')).map((r) => r.id);
    expect(ids).not.toContain(off.body.id);
    expect(ids).not.toContain(wrong.body.id);
  });
});

describe('auto-fill: Builty Bill No', () => {
  test('fills a blank bill no with the whole Tally number, audited as Tally Sync', async () => {
    const poId = await shipped();
    const bill = `${nextSerial()}/RM/26-27`;
    const r = await one({ target: 'bill', po_id: poId, value: bill, date: '2026-09-03', expected: null });
    expect(r).toMatchObject({ index: 0, target: 'bill', po_id: poId, result: 'applied', old: null, new: bill });

    const po = await poRow(poId);
    expect(po).toMatchObject({ bill_no: bill, bill_date: '2026-09-03' });
    expect(Number(po.updated_by)).toBe(tallySyncId);
    const audit = await lastAudit('ORDER_SUMMARY_AUTOFILL', 'entity_ref', poId);
    expect(Number(audit.user_id)).toBe(tallySyncId);
    expect(audit.entity_type).toBe('marketplace_po');
    expect(JSON.parse(audit.changes)).toEqual(expect.arrayContaining([
      { field: 'bill_no', old: null, new: bill }, { field: 'bill_date', old: null, new: '2026-09-03' },
    ]));
  });

  test('replaces the serial staff typed with the whole number, when it is still what RAMS read', async () => {
    const typed = nextSerial();
    const poId = await shipped({ bill: typed });
    const r = await one({ target: 'bill', po_id: poId, value: `${typed}/RM/26-27`, date: '2026-09-02', expected: typed, note: 'serial of the same invoice' });
    expect(r).toMatchObject({ result: 'applied', old: typed, new: `${typed}/RM/26-27` });
    expect((await poRow(poId)).bill_no).toBe(`${typed}/RM/26-27`);
    expect((await lastAudit('ORDER_SUMMARY_AUTOFILL', 'entity_ref', poId)).description).toMatch(/serial of the same invoice$/);
  });

  test('a person changed it since RAMS read it: refused, and their value stays', async () => {
    const poId = await shipped({ bill: nextSerial() });
    const theirs = nextSerial();
    await patchSummary(poId, { bill_no: theirs, bill_date: '2026-09-02' });
    const r = await one({ target: 'bill', po_id: poId, value: `${nextSerial()}/RM/26-27`, date: '2026-09-02', expected: 'what-RAMS-read' });
    expect(r.result).toBe('rejected');
    expect(r.reason).toMatch(/left for a person$/);
    expect((await poRow(poId)).bill_no).toBe(theirs);
  });

  test('already set: skipped, nothing written', async () => {
    const bill = `${nextSerial()}/RM/26-27`;
    const poId = await shipped({ bill });
    const r = await one({ target: 'bill', po_id: poId, value: bill, date: '2026-09-02', expected: bill });
    expect(r).toMatchObject({ result: 'skipped', reason: 'Already set' });
    expect(await lastAudit('ORDER_SUMMARY_AUTOFILL', 'entity_ref', poId)).toBeUndefined();
  });

  test('a number another PO already holds is refused', async () => {
    const bill = `${nextSerial()}/RM/26-27`;
    const holder = await shipped({ bill });
    const poId = await shipped();
    const r = await one({ target: 'bill', po_id: poId, value: bill, date: '2026-09-02', expected: null });
    expect(r).toMatchObject({ result: 'rejected', reason: `Bill no "${bill}" is already used on PO ${holder}` });
  });

  test('a deleted PO, a bad number or date, and a missing expected are refused', async () => {
    const deleted = await shipped();
    await db.execute({ sql: "UPDATE marketplace_pos SET status = 'Deleted' WHERE po_id = ?", args: [deleted] });
    const poId = await shipped();
    const res = await autofill([
      { target: 'bill', po_id: deleted, value: `${nextSerial()}/RM/26-27`, date: '2026-09-02', expected: null },
      { target: 'bill', po_id: poId, value: '607 RM', date: '2026-09-02', expected: null },
      { target: 'bill', po_id: poId, value: `${nextSerial()}/RM/26-27`, date: '02-09-2026', expected: null },
      { target: 'bill', po_id: poId, value: `${nextSerial()}/RM/26-27`, date: '2026-09-02' },
      { target: 'bill', po_id: 'NOPE999', value: `${nextSerial()}/RM/26-27`, date: '2026-09-02', expected: null },
    ]);
    expect(res.body.results.map((x) => x.reason)).toEqual([
      'PO is deleted',
      'Bill no may contain only letters, digits, dashes and slashes',
      'date must be a valid YYYY-MM-DD date',
      'expected is required — the value RAMS read (null for a blank field)',
      'PO not found',
    ]);
    expect(res.body).toMatchObject({ applied: 0, rejected: 5 });
    expect((await poRow(poId)).bill_no).toBeNull();
  });

  test('a PO billed on two invoices takes both, one per line, each with its date', async () => {
    const joined = `${nextSerial()}/RM/26-27A-${nextSerial()}/RM/26-27B`; // how staff got two into one field
    const poId = await shipped({ bill: joined });
    const bills = [`${nextSerial()}/RM/26-27`, `${nextSerial()}/RM/26-27`];
    const item = { target: 'bill', po_id: poId, value: bills.join('\n'), date: '2026-10-12\n2026-10-19', expected: joined };
    expect((await autofill([item], { dry_run: true })).body.results[0]).toMatchObject({ result: 'would_apply', new: bills.join('\n') });
    expect(await one(item)).toMatchObject({ result: 'applied', old: joined, new: bills.join('\n') });
    expect(await poRow(poId)).toMatchObject({ bill_no: bills.join('\n'), bill_date: '2026-10-12\n2026-10-19' });
    const audit = await lastAudit('ORDER_SUMMARY_AUTOFILL', 'entity_ref', poId);
    expect(audit.description).toBe(`Tally Sync set bill no on ${poId}: ${joined} → ${bills.join(', ')} (2026-10-12, 2026-10-19)`);

    // Sent again it is already so, and RAMS reads back exactly what it wrote.
    expect(await one({ ...item, expected: bills.join('\n') })).toMatchObject({ result: 'skipped', reason: 'Already set' });
    // Going back to one compares with both.
    expect((await one({ ...item, value: bills[0], date: '2026-10-12', expected: 'something else' })).reason)
      .toBe(`Bill no is now "${bills.join(', ')}", not "something else" as RAMS read it — left for a person`);
    expect(await one({ ...item, value: bills[0], date: '2026-10-12', expected: bills.join('\n') })).toMatchObject({ result: 'applied' });
    expect(await poRow(poId)).toMatchObject({ bill_no: bills[0], bill_date: '2026-10-12' });
  });

  test('each of several bills must be free, well formed and dated', async () => {
    const [a, b, c] = [1, 2, 3].map(() => `${nextSerial()}/RM/26-27`);
    const holder = await shipped({ bill: b });
    const poId = await shipped();
    const send = (value, date) => one({ target: 'bill', po_id: poId, value, date, expected: null });
    expect((await send(`${a}\n${b}`, '2026-10-12\n2026-10-19')).reason).toBe(`Bill no "${b}" is already used on PO ${holder}`);
    expect((await send(`${a}\n${c}`, '2026-10-12')).reason).toBe('Each bill no needs its own bill date (2 bill nos, 1 date)');
    expect((await send(a, '2026-10-12\n2026-10-19')).reason).toBe('Each bill no needs its own bill date (1 bill no, 2 dates)');
    expect((await send(`${a}\n${c}`, '2026-10-12\n19-10-2026')).reason).toBe('date must be a valid YYYY-MM-DD date');
    expect((await send(`${a}\n607 RM`, '2026-10-12\n2026-10-19')).reason).toBe('Bill no may contain only letters, digits, dashes and slashes');
    expect((await send(`${a}\n${a}`, '2026-10-12\n2026-10-19')).reason).toBe(`Bill no "${a}" is entered twice`);
    const eleven = Array.from({ length: 11 }, () => `${nextSerial()}/RM/26-27`).join('\n');
    expect((await send(eleven, Array(11).fill('2026-10-12').join('\n'))).reason).toBe('A PO takes at most 10 bill nos');
    expect((await poRow(poId)).bill_no).toBeNull();

    // And one of several is no longer free for another PO.
    expect((await send(`${a}\n${c}`, '2026-10-12\n2026-10-19')).result).toBe('applied');
    const other = await shipped();
    const again = await one({ target: 'bill', po_id: other, value: c, date: '2026-10-19', expected: null });
    expect(again).toMatchObject({ result: 'rejected', reason: `Bill no "${c}" is already used on PO ${poId}` });
  });

  test('dry run reports what it would write and writes nothing', async () => {
    const poId = await shipped();
    const bill = `${nextSerial()}/RM/26-27`;
    const res = await autofill([{ target: 'bill', po_id: poId, value: bill, date: '2026-09-02', expected: null }], { dry_run: true });
    expect(res.body).toMatchObject({ dry_run: true, would_apply: 1, applied: 0 });
    expect(res.body.results[0]).toMatchObject({ result: 'would_apply', old: null, new: bill });
    expect((await poRow(poId)).bill_no).toBeNull();
    expect(await lastAudit('ORDER_SUMMARY_AUTOFILL', 'entity_ref', poId)).toBeUndefined();
  });

  test('a refused item never stops the rest of the batch', async () => {
    const good = await shipped();
    const bill = `${nextSerial()}/RM/26-27`;
    const res = await autofill([
      { target: 'nonsense', po_id: good },
      { target: 'bill', po_id: good, value: bill, date: '2026-09-02', expected: null },
    ]);
    expect(res.body.results.map((x) => x.result)).toEqual(['rejected', 'applied']);
    expect(res.body.results[0].reason).toBe('target must be one of bill, rtv_cn');
    expect((await poRow(good)).bill_no).toBe(bill);
  });

  test('the batch itself must be a non-empty list of at most 200', async () => {
    expect((await autofill([])).status).toBe(400);
    expect((await S(request(app).post('/api/integration/autofill')).send({})).status).toBe(400);
    expect((await autofill(Array.from({ length: 201 }, () => ({ target: 'bill' })))).status).toBe(400);
  });
});

describe('auto-fill: RTV Credit Note Number', () => {
  const returned = async () => {
    const poId = await shipped();
    expect((await patchSummary(poId, { grn_status: 'Returned to Vendor' })).status).toBe(200);
    const { rows } = await db.execute({ sql: 'SELECT id FROM rtv_returns WHERE po_id = ?', args: [poId] });
    return { poId, rtvId: Number(rows[0].id) };
  };

  test("fills a blank CN with Tally's credit note number, audited as Tally Sync", async () => {
    const { poId, rtvId } = await returned();
    const r = await one({ target: 'rtv_cn', po_id: poId, value: '841', date: '2026-08-19', expected: null });
    expect(r).toMatchObject({ result: 'applied', old: null, new: '841' });
    const { rows: [row] } = await db.execute({ sql: 'SELECT * FROM rtv_returns WHERE id = ?', args: [rtvId] });
    expect(row).toMatchObject({ cn_number: '841', cn_date: '2026-08-19' });
    expect(Number(row.updated_by)).toBe(tallySyncId);
    const audit = await lastAudit('RTV_AUTOFILL', 'entity_id', rtvId);
    expect(Number(audit.user_id)).toBe(tallySyncId);
    expect(audit.entity_type).toBe('rtv_return');
  });

  test('a DN - Disposed row takes no credit note', async () => {
    const { poId, rtvId } = await returned();
    expect((await A(request(app).patch(`/api/rtv/${rtvId}`)).send({ status: 'DN - Disposed' })).status).toBe(200);
    const r = await one({ target: 'rtv_cn', po_id: poId, value: '842', date: '2026-08-19', expected: null });
    expect(r.result).toBe('rejected');
    expect(r.reason).toMatch(/DN - Disposed — no credit note follows$/);
  });

  test('a row off the RTV page is closed to edits', async () => {
    const { poId } = await returned();
    await patchSummary(poId, { grn_status: 'Pending' });
    const r = await one({ target: 'rtv_cn', po_id: poId, value: '843', date: '2026-08-19', expected: null });
    expect(r.reason).toMatch(/closed to edits$/);
  });

  test("the RTV page's own rules hold: letters, digits and dashes, compare-and-set, a PO with no RTV row", async () => {
    const { poId, rtvId } = await returned();
    await A(request(app).patch(`/api/rtv/${rtvId}`)).send({ cn_number: 'TYPED-1', cn_date: '2026-08-20' });
    const noRtv = await shipped();
    const res = await autofill([
      { target: 'rtv_cn', po_id: poId, value: 'CN/844', date: '2026-08-19', expected: 'TYPED-1' },
      { target: 'rtv_cn', po_id: poId, value: '844', date: '2026-08-19', expected: null },
      { target: 'rtv_cn', po_id: noRtv, value: '845', date: '2026-08-19', expected: null },
    ]);
    expect(res.body.results.map((x) => x.reason)).toEqual([
      'Credit Note Number must be alphanumeric (dashes allowed)',
      'Credit Note Number is now "TYPED-1", not blank as RAMS read it — left for a person',
      'No RTV row for this PO',
    ]);
  });
});
