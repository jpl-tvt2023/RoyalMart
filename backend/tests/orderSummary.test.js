const request = require('supertest');
const app = require('../app');
const { db } = require('./helpers/db');

let token;
let uidCounter = 0;
const uid = () => `${Date.now()}${uidCounter++}`;
const A = (r) => r.set('Authorization', `Bearer ${token}`);

const patchSummary = (poId, body) => A(request(app).patch(`/api/order-summary/${poId}`)).send(body);

// A marketplace PO nobody has dispatched yet -- still Open.
async function openPo(vendor) {
  const created = await A(request(app).post('/api/marketplace-pos')).send({
    vendor, vendor_po_id: `APPT-${uid()}`, po_date: '2026-10-20', city: 'Delhi',
    lines: [{ line_no: 1, item_code: 'ITEM-1', qty: 4 }],
  });
  expect(created.status).toBe(201);
  return created.body.po_id;
}

const appointmentOf = async (poId) => (await db.execute({
  sql: 'SELECT status, appointment_date, asn, appointment_id FROM marketplace_pos WHERE po_id = ?',
  args: [poId],
})).rows[0];

beforeAll(async () => {
  const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin' });
  token = login.body.accessToken;
  for (const v of ['Zepto', 'Blinkit', 'Now']) {
    await db.execute({ sql: 'INSERT OR IGNORE INTO vendors (name, is_active, has_parser) VALUES (?, 1, 1)', args: [v] });
  }
});

// The GRN page's Appointment Date may be set at any stage, dispatched or not,
// and on its own: the client dropped the rule that it needs its companion
// reference -- an ASN on Zepto, an Appointment ID on Now and Blinkit
// (2026-10-28). Only the formats are still checked.
describe('GRN appointment date', () => {
  test('an undispatched Zepto PO takes an appointment date with no ASN', async () => {
    const poId = await openPo('Zepto');
    expect((await patchSummary(poId, { appointment_date: '2026-10-30' })).status).toBe(200);
    expect(await appointmentOf(poId)).toMatchObject({ status: 'Open', appointment_date: '2026-10-30', asn: null });
  });

  test('Now and Blinkit take one with no Appointment ID', async () => {
    for (const vendor of ['Now', 'Blinkit']) {
      const poId = await openPo(vendor);
      expect((await patchSummary(poId, { appointment_date: '2026-10-31', appointment_id: '' })).status).toBe(200);
      expect(await appointmentOf(poId)).toMatchObject({ appointment_date: '2026-10-31', appointment_id: null });
    }
  });

  test('the formats are still checked', async () => {
    const poId = await openPo('Blinkit');
    const badId = await patchSummary(poId, { appointment_id: 'has space' });
    expect(badId.status).toBe(400);
    expect(badId.body.message).toBe('appointment_id must be alphanumeric (dashes allowed)');
    const badDate = await patchSummary(poId, { appointment_date: '30-10-2026' });
    expect(badDate.status).toBe(400);
    expect(badDate.body.message).toBe('Invalid appointment_date format (expected YYYY-MM-DD)');
  });
});

// The XLSX's "Date of Assign - Office POC": when the current Office POC was
// assigned, derived from the audit log (nothing stored). The API returns the
// audit row's naive UTC timestamp; the export converts it to IST.
describe('Office POC assigned date', () => {
  let pocA, pocB;

  const lastAuditAt = async (poId) => (await db.execute({
    sql: `SELECT timestamp FROM audit_logs WHERE entity_type = 'marketplace_po' AND entity_ref = ?
          ORDER BY timestamp DESC, id DESC LIMIT 1`,
    args: [poId],
  })).rows[0].timestamp;

  async function officePoc(name) {
    const res = await A(request(app).post('/api/users')).send({
      name, username: `opoc${uid()}`, password: 'Office#Poc2026x', roles: ['Office_POC'],
    });
    expect(res.status).toBe(201);
    return res.body.id ?? res.body.user?.id;
  }

  const assignedOn = async (poId) => {
    const res = await A(request(app).get('/api/order-summary')).query({ po_id: poId, status: 'All', page_size: 'all' });
    expect(res.status).toBe(200);
    const row = res.body.rows.find(r => r.po_id === poId);
    return row.office_poc_assigned_at;
  };

  beforeAll(async () => {
    pocA = await officePoc('Office Poc A');
    pocB = await officePoc('Office Poc B');
  });

  test('blank while nobody is assigned', async () => {
    const poId = await openPo('Zepto');
    expect(await assignedOn(poId)).toBeNull();
  });

  test('the day of the save that assigned the current POC', async () => {
    const poId = await openPo('Zepto');
    expect((await patchSummary(poId, { office_poc: pocA })).status).toBe(200);
    const stamped = await lastAuditAt(poId);
    expect(stamped).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(await assignedOn(poId)).toBe(stamped);

    // Back-date that assignment, then reassign in bulk: the latest one wins.
    await db.execute({
      sql: `UPDATE audit_logs SET timestamp = '2026-01-10 20:00:00'
            WHERE entity_type = 'marketplace_po' AND entity_ref = ?`,
      args: [poId],
    });
    expect(await assignedOn(poId)).toBe('2026-01-10 20:00:00');
    const bulk = await A(request(app).patch('/api/order-summary/bulk')).send({ po_ids: [poId], office_poc: pocB });
    expect(bulk.status).toBe(200);
    const reassigned = await assignedOn(poId);
    expect(reassigned).toBe(await lastAuditAt(poId));
    expect(reassigned > '2026-01-10 20:00:00').toBe(true);
  });

  test('a save that leaves the POC alone does not move the date', async () => {
    const poId = await openPo('Zepto');
    expect((await patchSummary(poId, { office_poc: pocA })).status).toBe(200);
    await db.execute({
      sql: `UPDATE audit_logs SET timestamp = '2026-02-01 05:00:00'
            WHERE entity_type = 'marketplace_po' AND entity_ref = ?`,
      args: [poId],
    });
    expect((await patchSummary(poId, { appointment_date: '2026-12-05' })).status).toBe(200);
    expect(await assignedOn(poId)).toBe('2026-02-01 05:00:00');
  });

  test('blank again once the POC is cleared', async () => {
    const poId = await openPo('Zepto');
    expect((await patchSummary(poId, { office_poc: pocA })).status).toBe(200);
    expect((await patchSummary(poId, { office_poc: null })).status).toBe(200);
    expect(await assignedOn(poId)).toBeNull();
  });
});
