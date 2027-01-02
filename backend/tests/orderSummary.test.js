const request = require('supertest');
const { createClient } = require('@libsql/client');
const app = require('../app');
const { db } = require('./helpers/db');
const { SORT_COLUMNS } = require('../src/controllers/orderSummary.controller');

let token;
let uidCounter = 0;
const uid = () => `${Date.now()}${uidCounter++}`;
const A = (r) => r.set('Authorization', `Bearer ${token}`);

const patchSummary = (poId, body) => A(request(app).patch(`/api/order-summary/${poId}`)).send(body);

// A marketplace PO nobody has dispatched yet -- still Open.
async function openPo(vendor, extra = {}) {
  const created = await A(request(app).post('/api/marketplace-pos')).send({
    vendor, vendor_po_id: `APPT-${uid()}`, po_date: '2026-10-20', city: 'Delhi', ...extra,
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
  const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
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

// Turso bills every row a query reads, and four pages load this list. A page
// picks its POs first and joins only those, so it has to match the whole list.
describe('reading a page at a time', () => {
  const CITY = 'Pagingpur';
  const PO_COUNT = 23;

  const fetchList = async (query) => {
    const res = await A(request(app).get('/api/order-summary')).query({ city: CITY, ...query });
    expect(res.status).toBe(200);
    return res.body;
  };

  beforeAll(async () => {
    const users = (await db.execute('SELECT id FROM users ORDER BY id LIMIT 3')).rows.map(r => r.id);
    await db.execute("INSERT OR IGNORE INTO couriers (name) VALUES ('Paging Courier')");
    const courier = (await db.execute("SELECT id FROM couriers WHERE name = 'Paging Courier'")).rows[0].id;
    for (let i = 0; i < PO_COUNT; i++) {
      const poId = await openPo(['Zepto', 'Blinkit', 'Now'][i % 3], {
        city: CITY,
        lines: Array.from({ length: 1 + (i % 3) }, (_, n) => ({ line_no: n + 1, item_code: `ITEM-${n}`, qty: 1 + (i % 4) })),
      });
      // Few distinct values and some blanks, so most sorts have ties.
      const pick = (...values) => values[i % values.length];
      await db.execute({
        sql: `UPDATE marketplace_pos SET updated_at = ?, office_poc = ?, warehouse_poc = ?, courier_id = ?,
                box = ?, note = ?, grn_qty = ?, dispatch_date = ?, po_expiry_date = ? WHERE po_id = ?`,
        args: [
          pick('2026-10-01 10:00:00', '2026-10-02 10:00:00'), pick(null, users[0], users[1 % users.length]),
          pick(users[0], null), pick(courier, null, null), pick(null, '2', '10'), pick('b', 'a', null),
          pick(5, null), pick('2026-10-21', null), pick('2026-11-01', '2026-11-02', null), poId,
        ],
      });
    }
  });

  test.each(Object.keys(SORT_COLUMNS).concat('the default'))('pages add up to the whole list, sorted by %s', async (key) => {
    for (const sort_dir of ['asc', 'desc']) {
      const sort = key === 'the default' ? {} : { sort_by: key, sort_dir };
      const all = await fetchList({ ...sort, page_size: 'all' });
      expect(all.rows).toHaveLength(PO_COUNT);

      const paged = [];
      for (let page = 1; page <= 3; page++) {
        const body = await fetchList({ ...sort, page, page_size: 10 });
        expect(body).toMatchObject({ total: PO_COUNT, page, page_size: 10 });
        expect(body.rows).toHaveLength(page === 3 ? 3 : 10);
        paged.push(...body.rows);
      }
      // Only the export shows the assigned date, and it asks for everything.
      expect(paged).toEqual(all.rows.map(({ office_poc_assigned_at, ...row }) => row));
    }
  });

  // Every query one request runs, with the plan SQLite chose for it.
  async function plansFor(query) {
    const spy = jest.spyOn(db, 'execute');
    await fetchList(query);
    const ran = spy.mock.calls.map(([stmt]) => stmt).filter(s => /FROM marketplace_pos p/.test(s.sql));
    spy.mockRestore();
    expect(ran.length).toBeGreaterThan(0);
    // On its own connection: EXPLAIN leaves the one it ran on holding a lock.
    const explainer = createClient({ url: process.env.TURSO_DATABASE_URL });
    try {
      const plans = [];
      for (const { sql, args } of ran) {
        const { rows } = await explainer.execute({ sql: `EXPLAIN QUERY PLAN ${sql}`, args });
        plans.push(...rows.map(r => r.detail));
      }
      return plans.join('\n');
    } finally {
      explainer.close();
    }
  }

  test('the export reads each PO its own history, never everyone\'s', async () => {
    const plan = await plansFor({ page_size: 'all' });
    expect(plan).toContain('idx_audit_entity_ref');
    expect(plan).not.toContain('idx_audit_entity_ts');
  });

  test('a page reads no history, and looks its POs up by id', async () => {
    const plan = await plansFor({ page: 1, page_size: 25 });
    expect(plan).not.toContain('idx_audit');
    expect(plan).toMatch(/SEARCH p USING (INDEX|COVERING INDEX) \S+ \(po_id=\?\)/);
  });
});

// The GRN page's expiry card counts POs, across all active vendors, whose
// expiry date falls in [today, today+7] and whose GRN is still open: not
// Returned to Vendor, not GRN Received. PO status does not matter. Pickup-date
// vendors (Amazon, Flipkart) are left out. A far-future window keeps other
// tests' POs out of the counts.
describe('GRN expiry card', () => {
  const FROM = '2031-03-01';
  const TO = '2031-03-08';
  const expiryCount = async () => {
    const res = await A(request(app).get('/api/order-summary/grn-expiry-count')).query({ from: FROM, to: TO });
    expect(res.status).toBe(200);
    return res.body.count;
  };
  const setPo = (poId, fields) => {
    const keys = Object.keys(fields);
    return db.execute({
      sql: `UPDATE marketplace_pos SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE po_id = ?`,
      args: [...keys.map(k => fields[k]), poId],
    });
  };
  const counted = [];
  const notCounted = [];

  beforeAll(async () => {
    for (const v of ['Amazon']) {
      await db.execute({ sql: 'INSERT OR IGNORE INTO vendors (name, is_active, has_parser) VALUES (?, 1, 1)', args: [v] });
    }
    const po = async (vendor, fields, extra) => { const id = await openPo(vendor, extra); await setPo(id, fields); return id; };

    // Counted: first and last day of the window; undispatched (Yet to
    // Dispatch); dispatched and pending; delivered, GRN pending.
    counted.push(await po('Zepto',   { po_expiry_date: FROM }));
    counted.push(await po('Blinkit', { po_expiry_date: TO, status: 'Closed' }));
    counted.push(await po('Now',     { po_expiry_date: '2031-03-04', status: 'Closed', grn_status: 'Delivered - GRN Pending' }));

    // Not counted: outside the window, closed GRN statuses, deleted, Amazon.
    notCounted.push(await po('Zepto',   { po_expiry_date: '2031-02-28' }));
    notCounted.push(await po('Zepto',   { po_expiry_date: '2031-03-09' }));
    notCounted.push(await po('Blinkit', { po_expiry_date: '2031-03-03', status: 'Closed', grn_status: 'Returned to Vendor' }));
    notCounted.push(await po('Blinkit', { po_expiry_date: '2031-03-03', status: 'Closed', grn_status: 'Delivered - GRN Received' }));
    notCounted.push(await po('Now',     { po_expiry_date: '2031-03-03', status: 'Deleted' }));
    notCounted.push(await po('Amazon',  { po_expiry_date: '2031-03-03', pickup_date: '2031-03-03' }, { pickup_date: '2031-03-03' }));
  });

  test('counts only open GRNs expiring in the window', async () => {
    expect(await expiryCount()).toBe(counted.length);
  });

  test('the All tab, filtered the way the card filters it, lists the same POs', async () => {
    const res = await A(request(app).get('/api/order-summary')).query({
      vendor: 'All', expiry_from: FROM, expiry_to: TO, page_size: 'all',
      grn_status: 'Yet to Dispatch,Pending,Out For Delivery,Delivered - GRN Pending',
    });
    expect(res.status).toBe(200);
    expect(res.body.rows.map(r => r.po_id).sort()).toEqual([...counted].sort());
  });

  test('from and to are required', async () => {
    const res = await A(request(app).get('/api/order-summary/grn-expiry-count')).query({ from: FROM });
    expect(res.status).toBe(400);
  });
});
