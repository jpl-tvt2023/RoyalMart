const request = require('supertest');
const zlib = require('zlib');
const app = require('../app');
const { db } = require('./helpers/db');
const { stageHolder } = require('./helpers/stageParty');

// Bills on outbound lots (migration 110): a PDF or a photo on a receipt or a
// challan line. One bill may cover several lots of ONE kind on ONE PO, stored
// once. A PO lists every bill of its lots, receipts and every stage's
// challans. Bills stay in ROMS -- RAMS is not sent them.

const FABRIC = { category: 'Raw Material', item_name: 'Handkerchief - Bundle Fabric' };
let token;
let adminId;
let uidCounter = 0;
const uid = () => `${Date.now().toString(36)}${uidCounter++}`;
// A unique Incoming No: the gate register's number is digits only (2026-12-19).
const gateNo = () => `${Date.now()}${uidCounter++}`;

const A = (r) => r.set('Authorization', `Bearer ${token}`);

// A small PDF and a JPEG, each made distinct so the blob store doesn't share
// them across tests unless a test means it to.
const pdf = (tag = uid()) => Buffer.from(`%PDF-1.4\n% bill ${tag}\n${'x'.repeat(2000)}\n%%EOF\n`);
const jpg = (tag = uid()) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`photo ${tag}`)]);

const upload = (src, id, bytes, { name = 'bill.pdf', query = {} } = {}) => A(request(app).post(`/api/bill-files/${src}/${id}`))
  .query({ name, ...query })
  .set('Content-Type', 'application/octet-stream')
  .send(bytes);
const listOf = (src, id) => A(request(app).get(`/api/bill-files/${src}/${id}`));
const share = (fileId, lots) => A(request(app).post(`/api/bill-files/file/${fileId}/share`)).send({ lots });
const removeBill = (fileId, all = false) => A(request(app).delete(`/api/bill-files/file/${fileId}`)).query(all ? { all: '1' } : {});
const poLots = (poId, src) => A(request(app).get(`/api/bill-files/po/${poId}/lots`)).query(src ? { src } : {});
const poFiles = (poId, src) => A(request(app).get(`/api/bill-files/po/${poId}/files`)).query(src ? { src } : {});
const bytesOf = (req) => req.buffer(true).parse((r, cb) => {
  const parts = [];
  r.on('data', (c) => parts.push(c));
  r.on('end', () => cb(null, Buffer.concat(parts)));
});

// A PO with one fabric line.
async function newPo() {
  const vendor = await A(request(app).post('/api/outbound-vendors')).send({ name: `Bill Vend ${uid()}`, articles: [FABRIC] });
  expect(vendor.status).toBe(201);
  const po = await A(request(app).post('/api/outbound-pos')).send({
    vendor_id: vendor.body.id, po_date: '2026-09-05', lines: [{ line_no: 1, ...FABRIC, qty: 100000, rate: 50 }],
  });
  expect(po.status).toBe(201);
  const lineId = (await A(request(app).get(`/api/outbound-pos/${po.body.id}`))).body.lines[0].id;
  return { poId: po.body.id, lineId };
}
async function lot(po) {
  const res = await A(request(app).post(`/api/outbound-pos/${po.poId}/lines/${po.lineId}/receipts`)).send({
    received_qty: 7, received_rate: 50, bill_no: `B-${uid()}`, checked_by: adminId,
    qty_in_metres: 100, incoming_no: gateNo(), incoming_stage: 'Processing',
    stage_party_name: (await stageHolder()).name,
  });
  expect(res.status).toBe(201);
  return res.body.id;
}
// A challan out of a Processing receipt, into Stitching.
async function challan(parentId, extra = {}) {
  const res = await A(request(app).post('/api/stitching')).send({
    parent_src: 'receipt', parent_id: parentId, party_name: 'Dyeing House', challan_type: 'Fresh', challan_no: `CH-${uid()}`,
    sent_qty: 10, received_qty: 10, received_dozens: 10, process_rate: 7, ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.id;
}
// A challan out of a Stitching lot, into Packing.
async function packingChallan(stitchingEntryId) {
  const res = await A(request(app).post('/api/stitching')).send({
    parent_src: 'entry', parent_id: stitchingEntryId, target_stage: 'Packing', party_name: 'Packer', challan_type: 'Fresh',
    challan_no: `PK-${uid()}`, sent_dozens: 5,
  });
  expect(res.status).toBe(201);
  return res.body.id;
}

let po;
beforeAll(async () => {
  const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
  token = login.body.accessToken;
  adminId = login.body.user.id;
  await db.execute({ sql: "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'Warehouse_POC')", args: [adminId] });
  po = await newPo();
});

afterAll(async () => {
  // stitching_entries holds foreign keys into the receipts other suites clear.
  await db.execute('DELETE FROM stitching_entries');
});

describe('adding bills', () => {
  test('a PDF on a receipt lot: listed, counted on the Stitching page and the PO, served back exactly', async () => {
    const receiptId = await lot(po);
    const bytes = pdf();
    const res = await upload('receipt', receiptId, bytes, { name: 'vendor bill.pdf', query: { original_size: bytes.length } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ src: 'receipt', ref_id: receiptId, name: 'vendor bill.pdf', kind: 'pdf', size: bytes.length });
    expect(res.body.uploaded_by_name).toBeTruthy();

    const list = await listOf('receipt', receiptId);
    expect(list.body).toEqual([expect.objectContaining({ id: res.body.id, also_on: [] })]);

    const page = await A(request(app).get('/api/stitching')).query({ page_size: 'all', stage: 'Processing' });
    expect(page.body.rows.find((r) => r.src === 'receipt' && r.id === receiptId).bill_file_count).toBe(1);
    const detail = await A(request(app).get(`/api/outbound-pos/${po.poId}`));
    expect(detail.body.lines[0].receipts.find((r) => r.id === receiptId).bill_file_count).toBe(1);

    const got = await bytesOf(A(request(app).get(`/api/bill-files/file/${res.body.id}`)));
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('application/pdf');
    expect(Buffer.compare(got.body, bytes)).toBe(0);
  });

  test('a photo on a challan; a gzip PDF unpacks to what was picked', async () => {
    const entryId = await challan(await lot(po));
    const photo = await upload('entry', entryId, jpg(), { name: 'bill-20261219-101500.jpg' });
    expect(photo.status).toBe(201);
    expect(photo.body.kind).toBe('image');

    const bytes = pdf();
    const packed = await upload('entry', entryId, zlib.gzipSync(bytes), { query: { gzip: '1' } });
    expect(packed.status).toBe(201);
    expect(packed.body.size).toBe(bytes.length);
    expect((await listOf('entry', entryId)).body).toHaveLength(2);
  });

  test('anything but a PDF or a photo is refused, whatever it is called', async () => {
    const receiptId = await lot(po);
    const res = await upload('receipt', receiptId, Buffer.from('MZ\x90\x00 not a bill'), { name: 'bill.pdf' });
    expect(res.status).toBe(415);
    expect((await listOf('receipt', receiptId)).body).toHaveLength(0);
  });

  test('over 4 MB is refused', async () => {
    const res = await upload('receipt', await lot(po), Buffer.alloc(4 * 1024 * 1024 + 10, 1));
    expect(res.status).toBe(413);
  });

  test('the same file twice on one lot is refused', async () => {
    const receiptId = await lot(po);
    const bytes = pdf();
    expect((await upload('receipt', receiptId, bytes)).status).toBe(201);
    expect((await upload('receipt', receiptId, bytes)).status).toBe(409);
  });

  test('at most 10 bills on a lot', async () => {
    const receiptId = await lot(po);
    for (let i = 0; i < 10; i++) expect((await upload('receipt', receiptId, jpg())).status).toBe(201);
    const res = await upload('receipt', receiptId, jpg());
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already has 10 bills/);
  });

  test('a write-off, a deleted receipt and an unknown lot take no bills', async () => {
    const parent = await lot(po);
    const off = await A(request(app).post('/api/stitching/write-off')).send({ parent_src: 'receipt', parent_id: parent, qty: 1, reason: 'torn' });
    expect((await upload('entry', off.body.id, pdf())).status).toBe(409);

    const gone = await lot(po);
    expect((await A(request(app).delete(`/api/outbound-pos/${po.poId}/lines/${po.lineId}/receipts/${gone}`))).status).toBe(200);
    expect((await upload('receipt', gone, pdf())).status).toBe(409);

    expect((await upload('receipt', 99999999, pdf())).status).toBe(404);
    expect((await upload('lot', 1, pdf())).status).toBe(400);
  });

  test('adding is audited on the lot: a receipt on its PO line, a challan on itself', async () => {
    const receiptId = await lot(po);
    await upload('receipt', receiptId, pdf(), { name: 'audit-me.pdf' });
    const { rows } = await db.execute({
      sql: "SELECT * FROM audit_logs WHERE action_type = 'BILL_FILE_ADD' AND entity_type = 'outbound_po_line' AND entity_id = ? ORDER BY id DESC LIMIT 1",
      args: [po.lineId],
    });
    // Named by its Incoming No as printed (115): the Stage Party's code, then the number.
    expect(rows[0].description).toContain(`audit-me.pdf on Receipt ${(await stageHolder()).code}-`);

    const entryId = await challan(receiptId);
    await upload('entry', entryId, pdf(), { name: 'job-work.pdf' });
    const { rows: e } = await db.execute({
      sql: "SELECT * FROM audit_logs WHERE action_type = 'BILL_FILE_ADD' AND entity_type = 'stitching_entry' AND entity_id = ? ORDER BY id DESC LIMIT 1",
      args: [entryId],
    });
    expect(e[0].description).toMatch(/job-work\.pdf on Challan CH-/);
  });
});

describe('one bill on several lots', () => {
  test('also= puts one bill on other receipts of the PO, stored once, each listing the others', async () => {
    const a = await lot(po);
    const b = await lot(po);
    const c = await lot(po);
    const res = await upload('receipt', a, pdf(), { query: { also: `receipt:${b},receipt:${c}` } });
    expect(res.status).toBe(201);
    expect(res.body.also_added.map((x) => x.ref_id)).toEqual([b, c]);
    expect(res.body.also_skipped).toEqual([]);
    const { rows } = await db.execute({
      sql: "SELECT COUNT(DISTINCT blob_id) AS n, COUNT(*) AS rows_n FROM outbound_bill_files WHERE src = 'receipt' AND ref_id IN (?, ?, ?)", args: [a, b, c],
    });
    expect([Number(rows[0].n), Number(rows[0].rows_n)]).toEqual([1, 3]);

    const onB = (await listOf('receipt', b)).body[0];
    expect(onB.also_on.map((x) => x.ref_id).sort()).toEqual([a, c].sort());
    expect(onB.also_on[0].label.startsWith(`Receipt ${(await stageHolder()).code}-`)).toBe(true);
  });

  test('a receipt\'s bill never goes on a challan, nor a challan\'s on a receipt', async () => {
    const r = await lot(po);
    const e = await challan(r);
    const up = await upload('receipt', r, pdf(), { query: { also: `entry:${e}` } });
    expect(up.status).toBe(201);
    expect(up.body.also_added).toEqual([]);
    expect(up.body.also_skipped).toEqual([{ src: 'entry', ref_id: e, reason: expect.stringMatching(/receipt's bill can't go on a challan/) }]);

    const onChallan = await upload('entry', e, pdf());
    const shared = await share(onChallan.body.id, [{ src: 'receipt', id: r }]);
    expect(shared.status).toBe(200);
    expect(shared.body.added).toEqual([]);
    expect(shared.body.skipped[0].reason).toMatch(/challan's bill can't go on a receipt/);
  });

  test('a lot of another PO is skipped, by also= and by share', async () => {
    const other = await newPo();
    const mine = await lot(po);
    const theirs = await lot(other);
    const up = await upload('receipt', mine, pdf(), { query: { also: `receipt:${theirs}` } });
    expect(up.body.also_skipped[0].reason).toMatch(/is not on PO/);
    const shared = await share(up.body.id, [{ src: 'receipt', id: theirs }]);
    expect(shared.body.skipped[0].reason).toMatch(/is not on PO/);
    expect((await listOf('receipt', theirs)).body).toHaveLength(0);
  });

  test('share attaches a bill already on the PO to more challan lines, audited as shared, refusing a duplicate', async () => {
    const parent = await lot(po);
    const x = await challan(parent);
    const y = await challan(parent);
    const first = await upload('entry', x, pdf(), { name: 'job.pdf' });
    const res = await share(first.body.id, [{ src: 'entry', id: y }, { src: 'entry', id: x }]);
    expect(res.status).toBe(200);
    expect(res.body.added.map((a) => a.ref_id)).toEqual([y]);
    expect(res.body.skipped).toEqual([{ src: 'entry', ref_id: x, reason: expect.stringMatching(/already on/) }]);
    expect((await listOf('entry', y)).body[0]).toMatchObject({ name: 'job.pdf', also_on: [expect.objectContaining({ ref_id: x })] });
    const { rows } = await db.execute({
      sql: "SELECT description FROM audit_logs WHERE action_type = 'BILL_FILE_ADD' AND entity_id = ? ORDER BY id DESC LIMIT 1", args: [y],
    });
    expect(rows[0].description).toMatch(/\(shared from Challan /);
    expect((await share(999999, [{ src: 'entry', id: y }])).status).toBe(404);
    expect((await share(first.body.id, [])).status).toBe(400);
  });
});

describe('a job-work bill covers only challans sent out of the same lot (client, 2026-12-20)', () => {
  const sameLot = /was sent out of a different lot/;

  test('also= and share put it on challans from the same lot, and skip any other lot', async () => {
    const p1 = await lot(po);
    const p2 = await lot(po);
    const x = await challan(p1);
    const y = await challan(p1);
    const z = await challan(p2);

    const up = await upload('entry', x, pdf(), { query: { also: `entry:${y},entry:${z}` } });
    expect(up.status).toBe(201);
    expect(up.body.also_added.map((a) => a.ref_id)).toEqual([y]);
    expect(up.body.also_skipped).toEqual([{ src: 'entry', ref_id: z, reason: expect.stringMatching(sameLot) }]);

    const shared = await share(up.body.id, [{ src: 'entry', id: z }]);
    expect(shared.status).toBe(200);
    expect(shared.body.added).toEqual([]);
    expect(shared.body.skipped[0].reason).toMatch(sameLot);
    expect((await listOf('entry', z)).body).toHaveLength(0);
  });

  test('a challan out of the next stage is another lot: a Packing challan out of x never shares x\'s bill', async () => {
    const p = await lot(po);
    const x = await challan(p);
    const pk = await packingChallan(x);
    const up = await upload('entry', x, pdf(), { query: { also: `entry:${pk}` } });
    expect(up.body.also_skipped[0].reason).toMatch(sameLot);
  });

  test('receipts still share across the whole PO', async () => {
    const a = await lot(po);
    const b = await lot(po);
    const up = await upload('receipt', a, pdf(), { query: { also: `receipt:${b}` } });
    expect(up.body.also_added.map((x) => x.ref_id)).toEqual([b]);
  });

  test('?for= narrows the PO\'s lots and bills to the ones that may share with that lot', async () => {
    const own = await newPo();
    const p1 = await lot(own);
    const p2 = await lot(own);
    const x = await challan(p1);
    const y = await challan(p1);
    const z = await challan(p2);
    await upload('entry', y, pdf(), { name: 'y.pdf' });
    await upload('entry', z, pdf(), { name: 'z.pdf' });

    const lots = await A(request(app).get(`/api/bill-files/po/${own.poId}/lots`)).query({ src: 'entry', for: `entry:${x}` });
    expect(lots.status).toBe(200);
    expect(lots.body.map((l) => l.id).sort()).toEqual([x, y].sort());
    expect(lots.body.every((l) => l.parent_key === `receipt:${p1}`)).toBe(true);

    const files = await A(request(app).get(`/api/bill-files/po/${own.poId}/files`)).query({ src: 'entry', for: `entry:${x}` });
    expect(files.status).toBe(200);
    expect(files.body.map((f) => f.name)).toEqual(['y.pdf']);

    // A receipt's lists are the whole PO's receipts, as before.
    const receipts = await A(request(app).get(`/api/bill-files/po/${own.poId}/lots`)).query({ src: 'receipt', for: `receipt:${p1}` });
    expect(receipts.body.map((l) => l.id).sort()).toEqual([p1, p2].sort());
    // Without for, every challan of the PO.
    expect((await poLots(own.poId, 'entry')).body.map((l) => l.id).sort()).toEqual([x, y, z].sort());
    expect((await A(request(app).get(`/api/bill-files/po/${own.poId}/lots`)).query({ for: 'entry:abc' })).status).toBe(400);
  });
});

describe('removing bills', () => {
  test('only this lot: the bill comes off it and stays on the others', async () => {
    const a = await lot(po);
    const b = await lot(po);
    const up = await upload('receipt', a, pdf(), { query: { also: `receipt:${b}` } });
    const del = await removeBill(up.body.id);
    expect(del.status).toBe(200);
    expect(del.body.removed).toHaveLength(1);
    expect((await listOf('receipt', a)).body).toHaveLength(0);
    const onB = (await listOf('receipt', b)).body;
    expect(onB).toHaveLength(1);
    expect(onB[0].also_on).toEqual([]);
    expect((await A(request(app).get(`/api/bill-files/file/${up.body.id}`))).status).toBe(404);
    expect((await removeBill(up.body.id)).status).toBe(404);
  });

  test('every lot on this PO: off each, an audit row each, and another PO\'s copy of the same file stays', async () => {
    const other = await newPo();
    const a = await lot(po);
    const b = await lot(po);
    const elsewhere = await lot(other);
    const bytes = pdf();
    const up = await upload('receipt', a, bytes, { query: { also: `receipt:${b}` } });
    await upload('receipt', elsewhere, bytes);

    const before = Number((await db.execute("SELECT COUNT(*) AS n FROM audit_logs WHERE action_type = 'BILL_FILE_REMOVE'")).rows[0].n);
    const del = await removeBill(up.body.id, true);
    expect(del.status).toBe(200);
    expect(del.body.removed.map((r) => r.ref_id).sort()).toEqual([a, b].sort());
    const after = Number((await db.execute("SELECT COUNT(*) AS n FROM audit_logs WHERE action_type = 'BILL_FILE_REMOVE'")).rows[0].n);
    expect(after - before).toBe(2);
    expect((await listOf('receipt', b)).body).toHaveLength(0);
    expect((await listOf('receipt', elsewhere)).body).toHaveLength(1);
  });
});

describe('a PO\'s bills', () => {
  test('lots: receipts first, then challans in chain order, each with its stage and bill count; no write-offs or deleted lots', async () => {
    const own = await newPo();
    const r = await lot(own);
    const st = await challan(r);
    const pk = await packingChallan(st);
    const off = await A(request(app).post('/api/stitching/write-off')).send({ parent_src: 'receipt', parent_id: r, qty: 1, reason: 'torn' });
    expect(off.status).toBe(201);
    const gone = await lot(own);
    await A(request(app).delete(`/api/outbound-pos/${own.poId}/lines/${own.lineId}/receipts/${gone}`));
    await upload('entry', pk, pdf());

    const res = await poLots(own.poId);
    expect(res.status).toBe(200);
    expect(res.body.map((l) => [l.src, l.id, l.stage])).toEqual([
      ['receipt', r, 'Processing'], ['entry', st, 'Stitching'], ['entry', pk, 'Packing'],
    ]);
    expect(res.body.find((l) => l.id === pk && l.src === 'entry')).toMatchObject({
      bill_file_count: 1, stage_label: 'Packing', party_name: 'Packer', label: expect.stringMatching(/^Challan PK-.* → Packing · Packer$/),
    });
    expect((await poLots(own.poId, 'entry')).body.map((l) => l.id)).toEqual([st, pk]);
    expect((await poLots(own.poId, 'receipt')).body.map((l) => l.id)).toEqual([r]);
  });

  test('files: each distinct bill once, with every lot it is on, by kind', async () => {
    const own = await newPo();
    const a = await lot(own);
    const b = await lot(own);
    const e = await challan(a);
    const shared = await upload('receipt', a, pdf(), { name: 'vendor.pdf', query: { also: `receipt:${b}` } });
    await upload('entry', e, jpg(), { name: 'job.jpg' });

    const all = (await poFiles(own.poId)).body;
    expect(all.map((f) => f.name).sort()).toEqual(['job.jpg', 'vendor.pdf']);
    const v = all.find((f) => f.name === 'vendor.pdf');
    expect(v).toMatchObject({ file_id: shared.body.id, src: 'receipt', kind: 'pdf' });
    expect(v.on.map((o) => o.ref_id).sort()).toEqual([a, b].sort());
    expect((await poFiles(own.poId, 'entry')).body.map((f) => f.name)).toEqual(['job.jpg']);
  });

  test('bills stay in ROMS: RAMS is not sent them', async () => {
    const saved = process.env.INTEGRATION_TOKEN;
    process.env.INTEGRATION_TOKEN = 'test-token-bills-0123456789';
    try {
      const S = (r) => r.set('Authorization', `Bearer ${process.env.INTEGRATION_TOKEN}`);
      expect((await S(request(app).get('/api/integration/refs/purchase-files'))).status).toBe(404);
      expect((await S(request(app).get('/api/integration/files/1'))).status).toBe(404);
    } finally {
      if (saved === undefined) delete process.env.INTEGRATION_TOKEN;
      else process.env.INTEGRATION_TOKEN = saved;
    }
  });
});
