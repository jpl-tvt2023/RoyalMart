const request = require('supertest');
const app = require('../app');
const { db, resetTable } = require('./helpers/db');

let token;
let adminUserId;
let activeCompanyId;
let inactiveCompanyId;
let warehousePocId;
// The warehouse migration 096 seeded. A receipt booked into the Warehouse stage
// names one, and every test here means this one unless it says otherwise.
let panchalId;
// The coded party a receipt at Processing, Stitching or Packing is booked under
// unless a test names its own: the Stage Party is asked there, and the Incoming
// No is a number in its book (115).
let holderName;
const JOB_STAGES = ['Processing', 'Stitching', 'Packing'];
const withParty = (body) => (JOB_STAGES.includes(body?.incoming_stage) && body.stage_party_name === undefined
  ? { ...body, stage_party_name: holderName } : body);
let uidCounter = 0;
const uid = () => `${Date.now()}-${uidCounter++}`;
// A unique Incoming No: the gate register's number is digits only (2026-12-19).
const gateNo = () => `${Date.now()}${uidCounter++}`;

const DEFAULT_ARTICLES = [{ category: 'Raw Material', item_name: 'Caps' }];

function createVendor(articles = DEFAULT_ARTICLES, overrides = {}) {
  return request(app)
    .post('/api/outbound-vendors')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: overrides.name || `Vendor ${uid()}`, articles });
}

function deactivateVendor(id) {
  return request(app).delete(`/api/outbound-vendors/${id}`).set('Authorization', `Bearer ${token}`);
}

// Turns a vendor's article record ({category, item_name, variant}) into a
// valid PO line payload, overridable per test. Received/short are no longer
// part of this payload — Short is edited via PATCH .../lines/:lineId, and
// Received is a computed sum of receipts (POST .../lines/:lineId/receipts).
function lineFor(article, overrides = {}) {
  return {
    category: article.category,
    item_name: article.item_name,
    variant: article.variant || null,
    qty: 1,
    rate: 10,
    ...overrides,
  };
}

// Billed Rate and Bill No are mandatory on every receipt, so default them in
// unless a test is specifically exercising their validation. Checked By is
// asked only at Panchal and Third Party, and ignored everywhere else -- it is
// supplied here so a receipt at either of those stages meets the rule by default.
// A warehouse is named at the Warehouse stage, and -- with no stage at all --
// on goods that never reach the Stitching page (107). Panchal unless the test
// says, which a stitching line with no stage never gets as far as reading.
function receiptBody(overrides = {}) {
  const body = { received_qty: 1, received_rate: 10, checked_by: warehousePocId, bill_no: 'B-DEF', ...overrides };
  if ((body.incoming_stage === 'Warehouse' || body.incoming_stage === undefined)
      && body.warehouse_id === undefined) body.warehouse_id = panchalId;
  return withParty(body);
}

function postReceipt(poId, lineId, body) {
  return request(app)
    .post(`/api/outbound-pos/${poId}/lines/${lineId}/receipts`)
    .set('Authorization', `Bearer ${token}`)
    .send(receiptBody(body));
}

function createPO(body) {
  return request(app).post('/api/outbound-pos').set('Authorization', `Bearer ${token}`).send(body);
}

function patchPO(id, body) {
  return request(app).patch(`/api/outbound-pos/${id}`).set('Authorization', `Bearer ${token}`).send(body);
}

function auditFor(entityType, entityId) {
  return request(app)
    .get('/api/audit-logs')
    .query({ entity_type: entityType, entity_id: entityId })
    .set('Authorization', `Bearer ${token}`);
}

// Convenience: create a vendor with one mapping, then a PO with one line
// against it. Returns { vendor, po, article }. Approval Date is mandatory
// alongside Approved By, so default one in whenever a test sets approved_by
// without also specifying approval_date.
async function createVendorAndPO(poOverrides = {}) {
  const vendor = await createVendor();
  const article = vendor.body.articles[0];
  const body = {
    vendor_id: vendor.body.id,
    lines: [lineFor(article)],
    ...poOverrides,
  };
  if (body.approved_by && !body.approval_date) body.approval_date = '2026-01-01';
  const po = await createPO(body);
  return { vendor, po, article };
}

// Fetch a PO and return its (active) line ids in line_no order.
async function lineIdsOf(poId) {
  const res = await request(app).get(`/api/outbound-pos/${poId}`).set('Authorization', `Bearer ${token}`);
  return res.body.lines.map(l => l.id);
}

beforeAll(async () => {
  const login = await request(app)
    .post('/api/auth/login')
    .send({ username: 'admin', password: 'RoyalMart#Admin24' });
  token = login.body.accessToken;
  adminUserId = login.body.user.id;

  // checked_by must be a user actually TAGGED Warehouse_POC — userHasRole is
  // strict, so being Admin is not enough. Tag the seeded admin rather than
  // minting a user, to avoid coupling these tests to the users table schema.
  await db.execute({
    sql: "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'Warehouse_POC')",
    args: [adminUserId],
  });
  warehousePocId = adminUserId;
  const { rows: seeded } = await db.execute("SELECT id FROM warehouses WHERE name = 'Panchal'");
  panchalId = Number(seeded[0].id);

  const code = `Q${Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('')}`;
  const holder = await request(app).post('/api/configurations/stitching-parties')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: `Holder ${uid()}`, inc_code: code, uses: JOB_STAGES });
  holderName = holder.body.name;

  const active = await request(app)
    .post('/api/configurations/companies')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: `Active Co ${uid()}` });
  activeCompanyId = active.body.id;

  const inactive = await request(app)
    .post('/api/configurations/companies')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: `Inactive Co ${uid()}` });
  inactiveCompanyId = inactive.body.id;
  await request(app)
    .delete(`/api/configurations/companies/${inactiveCompanyId}`)
    .set('Authorization', `Bearer ${token}`);
});

// Same FK-ordered reset as outboundVendors.test.js — outbound_pos must be
// cleared before outbound_vendors (no ON DELETE CASCADE on outbound_pos.vendor_id),
// and this exact order is kept identical across both test files regardless of
// which one Jest runs first within the same suite run. companies is
// intentionally never reset here: nothing in this file mutates the two
// fixture companies created above, so they don't need per-test isolation.
beforeEach(async () => {
  await resetTable('outbound_pos');
  await resetTable('outbound_po_lines');
  await resetTable('outbound_vendors');
  await resetTable('outbound_vendor_articles');
});

describe('Outbound POs API', () => {
  describe('POST /api/outbound-pos — create', () => {
    test('creates a PO with a valid vendor and one valid line', async () => {
      const vendor = await createVendor();
      const res = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0])] });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'Open' });
      expect(res.body.order_no).toMatch(/^\d{3,}$/);
    });

    test('rejects an unknown vendor_id', async () => {
      const res = await createPO({ vendor_id: 999999, lines: [lineFor(DEFAULT_ARTICLES[0])] });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Vendor not found/);
    });

    test('rejects an inactive vendor', async () => {
      const vendor = await createVendor();
      await deactivateVendor(vendor.body.id);
      const res = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0])] });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/is inactive/);
    });

    test('accepts a valid, active company_id', async () => {
      const vendor = await createVendor();
      const res = await createPO({
        vendor_id: vendor.body.id,
        company_id: activeCompanyId,
        lines: [lineFor(vendor.body.articles[0])],
      });
      expect(res.status).toBe(201);
    });

    test('rejects an unknown company_id', async () => {
      const vendor = await createVendor();
      const res = await createPO({
        vendor_id: vendor.body.id,
        company_id: 999999,
        lines: [lineFor(vendor.body.articles[0])],
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Company not found/);
    });

    test('rejects an inactive company_id', async () => {
      const vendor = await createVendor();
      const res = await createPO({
        vendor_id: vendor.body.id,
        company_id: inactiveCompanyId,
        lines: [lineFor(vendor.body.articles[0])],
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Company is inactive/);
    });

    test('allows an omitted approved_by (optional at creation)', async () => {
      const vendor = await createVendor();
      const res = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0])] });
      expect(res.status).toBe(201);
      const fetched = await request(app).get(`/api/outbound-pos/${res.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(fetched.body.approved_by).toBeNull();
    });

    test('rejects an approved_by that does not resolve to a real user', async () => {
      const vendor = await createVendor();
      const res = await createPO({
        vendor_id: vendor.body.id,
        approved_by: 999999,
        lines: [lineFor(vendor.body.articles[0])],
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/user not found/);
    });

    test('rejects an empty lines array', async () => {
      const vendor = await createVendor();
      const res = await createPO({ vendor_id: vendor.body.id, lines: [] });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/At least one line item is required/);
    });

    test('rejects a line tuple not in the vendor\'s article mappings', async () => {
      const vendor = await createVendor();
      const res = await createPO({
        vendor_id: vendor.body.id,
        lines: [lineFor({ category: 'Packaging', item_name: 'One Ply' })],
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/is not in the vendor's article mappings/);
    });

    test.each([
      ['qty', 0, /qty must be a number/],
      ['qty', -5, /qty must be a number/],
      ['rate', -1, /rate must be a number/],
    ])('rejects an invalid line field: %s=%p', async (field, value, expectedMessage) => {
      const vendor = await createVendor();
      const res = await createPO({
        vendor_id: vendor.body.id,
        lines: [lineFor(vendor.body.articles[0], { [field]: value })],
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(expectedMessage);
    });

    test('accepts a decimal qty', async () => {
      const vendor = await createVendor();
      const res = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty: 2.5 })] });
      expect(res.status).toBe(201);
      const fetched = await request(app).get(`/api/outbound-pos/${res.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(fetched.body.lines[0].qty).toBe(2.5);
    });

    test('ignores a client-supplied status and always derives it server-side', async () => {
      const vendor = await createVendor();
      const res = await createPO({
        vendor_id: vendor.body.id,
        status: 'Closed',
        lines: [lineFor(vendor.body.articles[0])],
      });
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('Open');
    });

    test('received/short in the create payload are ignored — every new line starts unreceived, so status is always Open', async () => {
      const vendor = await createVendor();
      const res = await createPO({
        vendor_id: vendor.body.id,
        lines: [lineFor(vendor.body.articles[0], { qty: 3, received: 2, short: 1 })],
      });
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('Open');
      const fetched = await request(app).get(`/api/outbound-pos/${res.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(fetched.body.lines[0].received).toBe(0);
      expect(fetched.body.lines[0].short).toBe(0);
    });

    describe('Approval Date — mandatory alongside Approved By', () => {
      test('rejects an approver without an approval_date', async () => {
        const vendor = await createVendor();
        const res = await createPO({
          vendor_id: vendor.body.id, approved_by: adminUserId,
          lines: [lineFor(vendor.body.articles[0])],
        });
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/Approval Date is required/);
      });

      test('accepts an approver with an approval_date', async () => {
        const vendor = await createVendor();
        const res = await createPO({
          vendor_id: vendor.body.id, approved_by: adminUserId, approval_date: '2026-01-01',
          lines: [lineFor(vendor.body.articles[0])],
        });
        expect(res.status).toBe(201);
      });

      test('no approver means no approval_date is required', async () => {
        const vendor = await createVendor();
        const res = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0])] });
        expect(res.status).toBe(201);
      });
    });
  });

  describe('GET /api/outbound-pos — list', () => {
    test('default view excludes Deleted POs', async () => {
      const { po: keep } = await createVendorAndPO();
      const { po: deleted } = await createVendorAndPO();
      await request(app).delete(`/api/outbound-pos/${deleted.body.id}`).set('Authorization', `Bearer ${token}`);

      const res = await request(app).get('/api/outbound-pos').set('Authorization', `Bearer ${token}`);
      const ids = res.body.rows.map(r => r.id);
      expect(ids).toContain(keep.body.id);
      expect(ids).not.toContain(deleted.body.id);
    });

    test('status=Deleted returns only Deleted POs', async () => {
      const { po: kept } = await createVendorAndPO();
      const { po: deleted } = await createVendorAndPO();
      await request(app).delete(`/api/outbound-pos/${deleted.body.id}`).set('Authorization', `Bearer ${token}`);

      const res = await request(app).get('/api/outbound-pos').query({ status: 'Deleted' }).set('Authorization', `Bearer ${token}`);
      const ids = res.body.rows.map(r => r.id);
      expect(ids).toContain(deleted.body.id);
      expect(ids).not.toContain(kept.body.id);
    });

    // Deleted used to be an exact whole-string mode, so mixing it with a live
    // status silently dropped it and returned only the live rows.
    test('status can mix Deleted with live statuses', async () => {
      const { po: open } = await createVendorAndPO();
      const { po: deleted } = await createVendorAndPO();
      await request(app).delete(`/api/outbound-pos/${deleted.body.id}`).set('Authorization', `Bearer ${token}`);

      const res = await request(app).get('/api/outbound-pos')
        .query({ status: 'Open,Deleted', page_size: 'all' }).set('Authorization', `Bearer ${token}`);
      const ids = res.body.rows.map(r => r.id);
      expect(ids).toContain(open.body.id);
      expect(ids).toContain(deleted.body.id);
    });

    test('an unrecognised status falls back to every live PO', async () => {
      const { po: kept } = await createVendorAndPO();
      const { po: deleted } = await createVendorAndPO();
      await request(app).delete(`/api/outbound-pos/${deleted.body.id}`).set('Authorization', `Bearer ${token}`);

      const res = await request(app).get('/api/outbound-pos')
        .query({ status: 'Bogus', page_size: 'all' }).set('Authorization', `Bearer ${token}`);
      const ids = res.body.rows.map(r => r.id);
      expect(ids).toContain(kept.body.id);
      expect(ids).not.toContain(deleted.body.id);
    });

    // Unticking every option of a filter is a deliberate "nothing qualifies",
    // which has to be distinguishable from an absent param (= unconstrained).
    test.each([
      ['status', { status: '__none_selected__' }],
      ['flag', { flag: '__none_selected__' }],
    ])('an emptied %s selection matches no POs at all', async (_label, query) => {
      await createVendorAndPO();

      const res = await request(app).get('/api/outbound-pos')
        .query({ ...query, page_size: 'all' }).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.rows).toEqual([]);
      expect(res.body.total ?? 0).toBe(0);
    });

    test('an emptied selection is distinct from an absent param', async () => {
      const { po } = await createVendorAndPO();

      const absent = await request(app).get('/api/outbound-pos')
        .query({ page_size: 'all' }).set('Authorization', `Bearer ${token}`);
      expect(absent.body.rows.map(r => r.id)).toContain(po.body.id);

      const emptied = await request(app).get('/api/outbound-pos')
        .query({ status: '__none_selected__', page_size: 'all' }).set('Authorization', `Bearer ${token}`);
      expect(emptied.body.rows).toEqual([]);
    });

    test('an emptied selection zeroes the item-name tab counts', async () => {
      await createVendorAndPO();
      const res = await request(app).get('/api/outbound-pos/item-name-counts')
        .query({ status: '__none_selected__' }).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(Object.values(res.body.counts || {}).every(n => Number(n) === 0)).toBe(true);
    });

    test('order_no filter strips leading zeros and matches by id', async () => {
      const { po } = await createVendorAndPO();
      const res = await request(app)
        .get('/api/outbound-pos')
        .query({ order_no: `0${po.body.order_no}` }) // extra leading zero on top of the padded order_no
        .set('Authorization', `Bearer ${token}`);
      expect(res.body.rows.map(r => r.id)).toEqual([po.body.id]);
    });

    test('a non-numeric order_no returns zero rows, not a 400', async () => {
      await createVendorAndPO();
      const res = await request(app).get('/api/outbound-pos').query({ order_no: 'abc' }).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.rows).toHaveLength(0);
    });

    test('vendor_id filter narrows to that vendor\'s POs', async () => {
      const { vendor: v1, po: po1 } = await createVendorAndPO();
      await createVendorAndPO();
      const res = await request(app).get('/api/outbound-pos').query({ vendor_id: v1.body.id }).set('Authorization', `Bearer ${token}`);
      expect(res.body.rows.map(r => r.id)).toEqual([po1.body.id]);
    });

    test('an invalid page_size falls back to 25', async () => {
      await createVendorAndPO();
      const res = await request(app).get('/api/outbound-pos').query({ page: 1, page_size: 999 }).set('Authorization', `Bearer ${token}`);
      expect(res.body.page_size).toBe(25);
    });

    test('omitting page and page_size returns everything unpaginated', async () => {
      await createVendorAndPO();
      await createVendorAndPO();
      const res = await request(app).get('/api/outbound-pos').set('Authorization', `Bearer ${token}`);
      expect(res.body.rows.length).toBe(res.body.total);
      expect(res.body.total).toBeGreaterThanOrEqual(2);
    });
  });

  // Builds a vendor with the given articles + one PO covering all of them,
  // bypassing createVendorAndPO (which always seeds a single 'Caps' article).
  async function createPOWithItems(items) {
    const vendor = await createVendor(items);
    const po = await createPO({
      vendor_id: vendor.body.id,
      lines: vendor.body.articles.map(a => lineFor(a)),
    });
    expect(po.status).toBe(201);
    return { vendor, po };
  }

  describe('GET /api/outbound-pos — item_name filter and item-name-counts', () => {
    test('item_name filter narrows to POs with a matching line', async () => {
      const { po: capsPO } = await createPOWithItems([{ category: 'Raw Material', item_name: 'Caps' }]);
      await createPOWithItems([{ category: 'Raw Material', item_name: 'Handkerchief' }]);

      const res = await request(app).get('/api/outbound-pos').query({ item_name: 'Caps' }).set('Authorization', `Bearer ${token}`);
      const ids = res.body.rows.map(r => r.id);
      expect(ids).toContain(capsPO.body.id);
      expect(ids.length).toBe(res.body.total);
    });

    test('filters POs, not lines — a matching PO still returns all its lines', async () => {
      const vendor = await createVendor([
        { category: 'Raw Material', item_name: 'Caps' },
        { category: 'Raw Material', item_name: 'Handkerchief' },
      ]);
      const po = await createPO({
        vendor_id: vendor.body.id,
        lines: [lineFor(vendor.body.articles[0]), lineFor(vendor.body.articles[1])],
      });
      expect(po.status).toBe(201);

      const res = await request(app).get('/api/outbound-pos').query({ item_name: 'Caps' }).set('Authorization', `Bearer ${token}`);
      const row = res.body.rows.find(r => r.id === po.body.id);
      expect(row).toBeDefined();
      expect(row.lines.map(l => l.item_name).sort()).toEqual(['Caps', 'Handkerchief']);
    });

    test('item-name-counts: per-item counts and the All total', async () => {
      const before = await request(app).get('/api/outbound-pos').set('Authorization', `Bearer ${token}`);
      const totalBefore = before.body.total;

      await createPOWithItems([{ category: 'Raw Material', item_name: 'Socks' }]);

      const counts = await request(app).get('/api/outbound-pos/item-name-counts').set('Authorization', `Bearer ${token}`);
      expect(counts.status).toBe(200);
      expect(counts.body.counts.Socks).toBeGreaterThanOrEqual(1);
      expect(counts.body.counts.All).toBe(totalBefore + 1);
    });

    test('item-name-counts respects other active filters', async () => {
      const { po } = await createPOWithItems([{ category: 'Raw Material', item_name: 'Bandana' }]);
      await request(app).delete(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);

      const counts = await request(app).get('/api/outbound-pos/item-name-counts').query({ status: 'Deleted' }).set('Authorization', `Bearer ${token}`);
      expect(counts.status).toBe(200);
      expect(counts.body.counts.Bandana).toBeGreaterThanOrEqual(1);

      const activeCounts = await request(app).get('/api/outbound-pos/item-name-counts').set('Authorization', `Bearer ${token}`);
      // The just-deleted PO's item shouldn't inflate the default (non-deleted) view.
      const deletedContribution = activeCounts.body.counts.Bandana || 0;
      expect(deletedContribution).toBeLessThan(counts.body.counts.Bandana);
    });
  });

  describe('GET /api/outbound-pos/:id — getOne', () => {
    test('returns the full PO with order_no and lines', async () => {
      const { po } = await createVendorAndPO();
      const res = await request(app).get(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.order_no).toBe(po.body.order_no);
      expect(res.body.lines).toHaveLength(1);
    });

    test('404 for an unknown id', async () => {
      const res = await request(app).get('/api/outbound-pos/999999').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(404);
    });
  });

  describe('PATCH /api/outbound-pos/:id — update', () => {
    test('404 for an unknown id', async () => {
      const res = await patchPO(999999, { po_date: '2026-01-01' });
      expect(res.status).toBe(404);
    });

    test('mandatory-approver gate: an edit that omits approved_by 400s while it is still unset', async () => {
      const { po } = await createVendorAndPO(); // no approved_by set
      const blocked = await patchPO(po.body.id, { po_date: '2026-01-05' });
      expect(blocked.status).toBe(400);
      expect(blocked.body.message).toMatch(/Approved By is required/);

      const approved = await patchPO(po.body.id, { po_date: '2026-01-05', approved_by: adminUserId, approval_date: '2026-01-05' });
      expect(approved.status).toBe(200);
      expect(approved.body.po_date).toBe('2026-01-05');
    });

    test('once approved, a later edit that omits approved_by from the body still succeeds', async () => {
      const { po } = await createVendorAndPO({ approved_by: adminUserId });
      const res = await patchPO(po.body.id, { po_date: '2026-02-02' });
      expect(res.status).toBe(200);
      expect(res.body.approved_by).toBe(adminUserId);
    });

    test('explicitly clearing approved_by on an already-approved PO is rejected', async () => {
      const { po } = await createVendorAndPO({ approved_by: adminUserId });
      const res = await patchPO(po.body.id, { approved_by: '' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Approved By is required/);
    });

    test('received/short in a lines-replace payload are ignored — status stays derived from actual receipts/short', async () => {
      const { po, article } = await createVendorAndPO({ approved_by: adminUserId });
      const res = await patchPO(po.body.id, {
        lines: [lineFor(article, { qty: 2, received: 2 })],
      });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('Open'); // received:2 in the payload is not read; nothing has actually been received
    });

    test('ignores a client-supplied status on update the same way create does', async () => {
      const { po } = await createVendorAndPO({ approved_by: adminUserId });
      const res = await patchPO(po.body.id, { status: 'Closed' });
      expect(res.status).toBe(200);
      // status is always recomputed from the PO's actual lines (never taken
      // from the client) — here it recomputes to the same value since nothing
      // about the underlying lines changed.
      expect(res.body.status).toBe('Open');
    });

    describe('Approval Date — mandatory alongside Approved By on change', () => {
      test('rejects setting the approver for the first time without approval_date', async () => {
        const { po } = await createVendorAndPO();
        const res = await patchPO(po.body.id, { approved_by: adminUserId });
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/Approval Date is required/);
      });

      test('accepts setting the approver with approval_date', async () => {
        const { po } = await createVendorAndPO();
        const res = await patchPO(po.body.id, { approved_by: adminUserId, approval_date: '2026-02-02' });
        expect(res.status).toBe(200);
        expect(res.body.approval_date).toBe('2026-02-02');
      });

      test('leaves approval_date untouched when the approver is not changed', async () => {
        const { po } = await createVendorAndPO({ approved_by: adminUserId }); // defaults approval_date to 2026-01-01
        const res = await patchPO(po.body.id, { po_date: '2026-05-05' });
        expect(res.status).toBe(200);
        expect(res.body.approval_date).toBe('2026-01-01');
      });
    });

    describe('Line identity across edits — lines are upserted by id, not wiped and recreated', () => {
      test('resubmitting a line with its id updates in place; omitting a previously-existing line soft-deletes it', async () => {
        const vendor = await createVendor([
          { category: 'Raw Material', item_name: 'Caps' },
          { category: 'Packaging', item_name: 'Corrugated' },
        ]);
        const [articleA, articleB] = vendor.body.articles;
        const created = await createPO({
          vendor_id: vendor.body.id, approved_by: adminUserId, approval_date: '2026-01-01',
          lines: [lineFor(articleA), lineFor(articleB)],
        });
        const before = await request(app).get(`/api/outbound-pos/${created.body.id}`).set('Authorization', `Bearer ${token}`);
        const [lineA, lineB] = before.body.lines;

        const updated = await patchPO(created.body.id, {
          lines: [{ id: lineA.id, line_no: 1, category: lineA.category, item_name: lineA.item_name, variant: lineA.variant, qty: 9, rate: lineA.rate }],
        });
        expect(updated.status).toBe(200);
        expect(updated.body.lines).toHaveLength(1);
        expect(updated.body.lines[0]).toMatchObject({ id: lineA.id, qty: 9 });

        const withDeleted = await request(app)
          .get(`/api/outbound-pos/${created.body.id}`).query({ include_deleted: 1 }).set('Authorization', `Bearer ${token}`);
        const droppedLine = withDeleted.body.lines.find(l => l.id === lineB.id);
        expect(droppedLine).toBeTruthy();
        expect(droppedLine.deleted_at).toBeTruthy();
      });
    });

    test('a company_id in the body is validated for existence but NOT for is_active (looser than create)', async () => {
      // Documents an asymmetry found while reading the controller: create()
      // checks both existence and is_active for company_id, update() only
      // checks existence. This locks in current behavior rather than assuming
      // it — flag to the team if this asymmetry isn't intentional.
      const { po } = await createVendorAndPO({ approved_by: adminUserId });
      const res = await patchPO(po.body.id, { company_id: inactiveCompanyId });
      expect(res.status).toBe(200);
      expect(res.body.company_id).toBe(inactiveCompanyId);
    });

    test('vendor_id in the body is silently ignored (server-side vendor lock)', async () => {
      const { po, vendor: originalVendor } = await createVendorAndPO({ approved_by: adminUserId });
      const otherVendor = await createVendor();
      const res = await patchPO(po.body.id, { vendor_id: otherVendor.body.id });
      expect(res.status).toBe(200);
      expect(res.body.vendor_id).toBe(originalVendor.body.id);
    });

    test('blocked entirely once status is Deleted', async () => {
      const { po } = await createVendorAndPO({ approved_by: adminUserId });
      await request(app).delete(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);
      const res = await patchPO(po.body.id, { po_date: '2026-03-03' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/PO is deleted; restore it first/);
    });
  });

  describe('Update grandfathering (regression) — protects existing lines from vendor config edits', () => {
    test('a pre-existing line survives its mapping being removed from the vendor, but a new tuple is still rejected', async () => {
      const vendor = await createVendor([{ category: 'Raw Material', item_name: 'Caps' }]);
      const articleA = vendor.body.articles[0];
      const po = await createPO({
        vendor_id: vendor.body.id,
        approved_by: adminUserId,
        approval_date: '2026-01-01',
        lines: [lineFor(articleA)],
      });
      expect(po.status).toBe(201);

      // Replace the vendor's articles so mapping A no longer exists.
      const vendorUpdate = await request(app)
        .patch(`/api/outbound-vendors/${vendor.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ articles: [{ category: 'Packaging', item_name: 'Corrugated' }] });
      expect(vendorUpdate.status).toBe(200);

      // Resubmitting the PO's existing line A unchanged must still succeed.
      const resubmit = await patchPO(po.body.id, { lines: [lineFor(articleA)] });
      expect(resubmit.status).toBe(200);
      expect(resubmit.body.lines[0]).toMatchObject({ category: 'Raw Material', item_name: 'Caps' });

      // Adding a brand-new tuple that was never mapped for this vendor is still rejected.
      const addNew = await patchPO(po.body.id, {
        lines: [lineFor(articleA), lineFor({ category: 'Others', item_name: 'Never Mapped' })],
      });
      expect(addNew.status).toBe(400);
      expect(addNew.body.message).toMatch(/is not in the vendor's article mappings/);
    });
  });

  describe('DELETE /api/outbound-pos/:id — soft delete', () => {
    test('404 for an unknown id', async () => {
      const res = await request(app).delete('/api/outbound-pos/999999').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(404);
    });

    test('soft-deletes: status becomes Deleted, row still fetchable', async () => {
      const { po } = await createVendorAndPO();
      const res = await request(app).delete(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('Deleted');
      const fetched = await request(app).get(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(fetched.status).toBe(200);
      expect(fetched.body.status).toBe('Deleted');
    });

    test('deleting an already-deleted PO is rejected', async () => {
      const { po } = await createVendorAndPO();
      await request(app).delete(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);
      const res = await request(app).delete(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/PO is already deleted/);
    });
  });

  describe('POST /api/outbound-pos/:id/restore', () => {
    test('404 for an unknown id', async () => {
      const res = await request(app).post('/api/outbound-pos/999999/restore').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(404);
    });

    test('rejects restoring a PO that is not deleted', async () => {
      const { po } = await createVendorAndPO();
      const res = await request(app).post(`/api/outbound-pos/${po.body.id}/restore`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/PO is not deleted/);
    });

    test('restoring a fully-received PO re-derives Closed, not a blind reset to Open', async () => {
      const vendor = await createVendor();
      const closedPo = await createPO({
        vendor_id: vendor.body.id,
        lines: [lineFor(vendor.body.articles[0], { qty: 2 })],
      });
      const [lineId] = await lineIdsOf(closedPo.body.id);
      await postReceipt(closedPo.body.id, lineId, { received_qty: 2 });
      const midway = await request(app).get(`/api/outbound-pos/${closedPo.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(midway.body.status).toBe('Closed');
      await request(app).delete(`/api/outbound-pos/${closedPo.body.id}`).set('Authorization', `Bearer ${token}`);

      const res = await request(app).post(`/api/outbound-pos/${closedPo.body.id}/restore`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('Closed');
    });

    test('restoring a PO whose lines are all untouched re-derives Open', async () => {
      const { po } = await createVendorAndPO();
      await request(app).delete(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);
      const res = await request(app).post(`/api/outbound-pos/${po.body.id}/restore`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('Open');
    });
  });

  describe('PATCH /api/outbound-pos/:id/lines/:lineId — update Short', () => {
    test('updates short and recomputes the PO header status', async () => {
      const vendor = await createVendor();
      const created = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty: 2 })] });
      const [lineId] = await lineIdsOf(created.body.id);

      const res = await request(app)
        .patch(`/api/outbound-pos/${created.body.id}/lines/${lineId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ short: 2 });
      expect(res.status).toBe(200);
      expect(res.body.line.short).toBe(2);

      const after = await request(app).get(`/api/outbound-pos/${created.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(after.body.status).toBe('Closed');
    });

    test('rejects a negative short', async () => {
      const vendor = await createVendor();
      const created = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0])] });
      const [lineId] = await lineIdsOf(created.body.id);
      const res = await request(app)
        .patch(`/api/outbound-pos/${created.body.id}/lines/${lineId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ short: -1 });
      expect(res.status).toBe(400);
    });

    test('404 for a line that does not belong to this PO', async () => {
      const v1 = await createVendor();
      const p1 = await createPO({ vendor_id: v1.body.id, lines: [lineFor(v1.body.articles[0])] });
      const v2 = await createVendor();
      const p2 = await createPO({ vendor_id: v2.body.id, lines: [lineFor(v2.body.articles[0])] });
      const [otherLineId] = await lineIdsOf(p2.body.id);

      const res = await request(app)
        .patch(`/api/outbound-pos/${p1.body.id}/lines/${otherLineId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ short: 1 });
      expect(res.status).toBe(404);
    });
  });

  describe('Receipts — multi-bill receiving per line', () => {
    async function setupLine(qty = 5) {
      const vendor = await createVendor();
      const created = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty })] });
      const [lineId] = await lineIdsOf(created.body.id);
      return { poId: created.body.id, lineId };
    }

    test('adding two receipts sums into the line\'s received total and can close the line', async () => {
      const { poId, lineId } = await setupLine(5);
      await postReceipt(poId, lineId, { received_qty: 2, received_rate: 60, bill_no: 'B-1' });
      await postReceipt(poId, lineId, { received_qty: 3, received_rate: 65, bill_no: 'B-2' });
      const fetched = await request(app).get(`/api/outbound-pos/${poId}`).set('Authorization', `Bearer ${token}`);
      expect(fetched.body.lines[0].received).toBe(5);
      expect(fetched.body.status).toBe('Closed');
    });

    test('rejects a received_qty <= 0', async () => {
      const { poId, lineId } = await setupLine();
      const res = await postReceipt(poId, lineId, { received_qty: 0 });
      expect(res.status).toBe(400);
    });

    test('updating a receipt recomputes the line total', async () => {
      const { poId, lineId } = await setupLine(5);
      const created = await postReceipt(poId, lineId, { received_qty: 2 });
      await request(app).patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}`).set('Authorization', `Bearer ${token}`).send({ received_qty: 4 });
      const fetched = await request(app).get(`/api/outbound-pos/${poId}`).set('Authorization', `Bearer ${token}`);
      expect(fetched.body.lines[0].received).toBe(4);
    });

    test('deleting a receipt excludes it from the sum; restoring brings it back', async () => {
      const { poId, lineId } = await setupLine(5);
      const created = await postReceipt(poId, lineId, { received_qty: 3 });

      let fetched = await request(app).get(`/api/outbound-pos/${poId}`).set('Authorization', `Bearer ${token}`);
      expect(fetched.body.lines[0].received).toBe(3);

      const del = await request(app).delete(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(del.status).toBe(200);
      fetched = await request(app).get(`/api/outbound-pos/${poId}`).set('Authorization', `Bearer ${token}`);
      expect(fetched.body.lines[0].received).toBe(0);

      const restore = await request(app).post(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}/restore`).set('Authorization', `Bearer ${token}`);
      expect(restore.status).toBe(200);
      fetched = await request(app).get(`/api/outbound-pos/${poId}`).set('Authorization', `Bearer ${token}`);
      expect(fetched.body.lines[0].received).toBe(3);
    });

    test('line and receipt actions are all logged under entityType outbound_po_line for one unified history', async () => {
      const { poId, lineId } = await setupLine(5);
      await postReceipt(poId, lineId, { received_qty: 2, bill_no: 'B-99' });
      await request(app).patch(`/api/outbound-pos/${poId}/lines/${lineId}`).set('Authorization', `Bearer ${token}`).send({ short: 1 });
      const res = await auditFor('outbound_po_line', lineId);
      const types = res.body.map(e => e.action_type);
      expect(types).toContain('OUTBOUND_PO_LINE_CREATE');
      expect(types).toContain('OUTBOUND_PO_LINE_RECEIPT_CREATE');
      expect(types).toContain('OUTBOUND_PO_LINE_SHORT_UPDATE');
    });

    test('a status transition triggered by a receipt is also logged on the PO\'s own audit trail', async () => {
      const { poId, lineId } = await setupLine(2);
      await postReceipt(poId, lineId, { received_qty: 2 });
      const res = await auditFor('outbound_po', poId);
      const entry = res.body.find(e => e.action_type === 'OUTBOUND_PO_STATUS_UPDATE');
      expect(entry).toBeTruthy();
      expect(entry.changes.find(c => c.field === 'status')).toMatchObject({ old: 'Open', new: 'Closed' });
    });
  });

  describe('Receipt field validation', () => {
    async function setupLine(qty = 5) {
      const vendor = await createVendor();
      const created = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty })] });
      const [lineId] = await lineIdsOf(created.body.id);
      return { poId: created.body.id, lineId };
    }
    const rawPost = (poId, lineId, body) => request(app)
      .post(`/api/outbound-pos/${poId}/lines/${lineId}/receipts`)
      .set('Authorization', `Bearer ${token}`).send(body);

    test.each([
      ['omitted', {}],
      ['empty string', { received_rate: '' }],
      ['null', { received_rate: null }],
    ])('rejects a receipt whose billed rate is %s', async (_label, patch) => {
      const { poId, lineId } = await setupLine();
      const res = await rawPost(poId, lineId, { received_qty: 1, checked_by: warehousePocId, warehouse_id: panchalId, ...patch });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Billed Rate is required/);
    });

    test('rejects a negative billed rate', async () => {
      const { poId, lineId } = await setupLine();
      const res = await rawPost(poId, lineId, { received_qty: 1, received_rate: -1, checked_by: warehousePocId, warehouse_id: panchalId });
      expect(res.status).toBe(400);
    });

    const checkedByOf = async (receiptId) => (await db.execute({
      sql: 'SELECT checked_by FROM outbound_po_line_receipts WHERE id = ?',
      args: [receiptId],
    })).rows[0].checked_by;

    const untaggedUser = async () => (await db.execute({
      sql: `INSERT INTO users (name, username, email, password_hash, is_first_login)
            VALUES (?, ?, ?, 'x', 0) RETURNING id`,
      args: [`Untagged ${uid()}`, `untagged-${uid()}`, `untagged-${uid()}@x.com`],
    })).rows[0].id;
    const patchOne = (poId, lineId, receiptId, body) => request(app)
      .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${receiptId}`)
      .set('Authorization', `Bearer ${token}`).send(body);

    // Goods that never reach the Stitching page are checked as they are received
    // or never -- no challan follows them -- so every such receipt names a
    // Warehouse POC, in the challan's words. (A stitching receipt asks only at
    // Panchal and Third Party: see "Checked By at the checker stages" below.)
    test('a receipt off the Stitching page needs a Warehouse POC', async () => {
      const { poId, lineId } = await setupLine();
      const body = { received_qty: 1, received_rate: 10, bill_no: `B-${uid()}`, warehouse_id: panchalId };

      const missing = await rawPost(poId, lineId, body);
      expect(missing.status).toBe(400);
      expect(missing.body.message).toBe('Checked By is required');

      const untagged = await rawPost(poId, lineId, { ...body, checked_by: await untaggedUser() });
      expect(untagged.status).toBe(400);
      expect(untagged.body.message).toBe('Checked By must be a user tagged Warehouse_POC');

      const nobody = await rawPost(poId, lineId, { ...body, checked_by: 99999 });
      expect(nobody.status).toBe(400);
      expect(nobody.body.message).toBe('Checked By: user not found');

      const ok = await rawPost(poId, lineId, { ...body, checked_by: warehousePocId });
      expect(ok.status).toBe(201);
      expect(Number(await checkedByOf(ok.body.id))).toBe(warehousePocId);
    });

    // Rows from before Checked By was asked again hold no checker (053's
    // synthesized ones) or whoever typed them. Neither is rewritten: an edit that
    // does not touch the checker still saves, one that names a checker is held
    // to the rule, and the detail page flags a stored name that is no POC.
    test('an older receipt keeps taking unrelated edits, and is flagged when its checker is no POC', async () => {
      const { poId, lineId } = await setupLine();
      const created = await postReceipt(poId, lineId, { received_qty: 1 });
      expect(created.status).toBe(201);
      const getLine = async () => (await request(app).get(`/api/outbound-pos/${poId}`)
        .set('Authorization', `Bearer ${token}`)).body.lines[0];
      expect((await getLine()).receipts[0].checked_by_is_poc).toBe(1);

      const typist = await untaggedUser();
      for (const stored of [null, typist]) {
        await db.execute({
          sql: 'UPDATE outbound_po_line_receipts SET checked_by = ? WHERE id = ?',
          args: [stored, created.body.id],
        });
        const edited = await patchOne(poId, lineId, created.body.id, { note: `Recounted ${uid()}` });
        expect(edited.status).toBe(200);
        const kept = await checkedByOf(created.body.id);
        expect(kept == null ? null : Number(kept)).toBe(stored);
        expect((await getLine()).receipts[0].checked_by_is_poc).toBe(0);
      }

      const restated = await patchOne(poId, lineId, created.body.id, { checked_by: typist });
      expect(restated.status).toBe(400);
      expect(restated.body.message).toBe('Checked By must be a user tagged Warehouse_POC');

      const fixed = await patchOne(poId, lineId, created.body.id, { checked_by: warehousePocId });
      expect(fixed.status).toBe(200);
      expect((await getLine()).receipts[0].checked_by_is_poc).toBe(1);
    });

    test('accepts a receipt with no incoming_no — it is optional by design', async () => {
      const { poId, lineId } = await setupLine();
      const res = await postReceipt(poId, lineId, { received_qty: 1 });
      expect(res.status).toBe(201);
    });

    // The gate register's number is digits only (the user, 2026-12-19): the
    // code before it comes from the stage. Free text let one gate entry be
    // keyed several ways, which RAMS then read as several deliveries.
    test.each([['4521'], ['0'], ['20260077']])('accepts incoming_no %p', async (value) => {
      const { poId, lineId } = await setupLine();
      const res = await postReceipt(poId, lineId, { received_qty: 1, incoming_no: value });
      expect(res.status).toBe(201);
      const { rows } = await db.execute({
        sql: 'SELECT incoming_no FROM outbound_po_line_receipts WHERE id = ?',
        args: [res.body.id],
      });
      expect(rows[0].incoming_no).toBe(value);
    });

    test.each([['IN-4521'], ['A/2026/0077'], ['abc'], ['1.5'], ['-1'], ['PNL349'], ['151 (MKC-12)']])('rejects incoming_no %p — digits only', async (value) => {
      const { poId, lineId } = await setupLine();
      const res = await postReceipt(poId, lineId, { received_qty: 1, incoming_no: value });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Incoming No must be a number (digits only)');
    });

    // The reason migration 066 rebuilt the column as TEXT rather than leaving
    // INTEGER affinity to carry the letters: affinity coerces an all-digit
    // value losslessly, and the register genuinely uses leading zeros.
    test('a numeric-looking incoming_no keeps its leading zeros', async () => {
      const { poId, lineId } = await setupLine();
      const res = await postReceipt(poId, lineId, { received_qty: 1, incoming_no: '0077' });
      expect(res.status).toBe(201);
      const { rows } = await db.execute({
        sql: 'SELECT incoming_no, typeof(incoming_no) AS t FROM outbound_po_line_receipts WHERE id = ?',
        args: [res.body.id],
      });
      expect(rows[0].incoming_no).toBe('0077');
      expect(rows[0].t).toBe('text');
    });

    test('a whitespace-only incoming_no is rejected rather than stored as NULL', async () => {
      const { poId, lineId } = await setupLine();
      const res = await postReceipt(poId, lineId, { received_qty: 1, incoming_no: '   ' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Incoming No/);
    });

    test('an over-long incoming_no is rejected', async () => {
      const { poId, lineId } = await setupLine();
      const res = await postReceipt(poId, lineId, { received_qty: 1, incoming_no: 'X'.repeat(51) });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Incoming No/);
    });

    test('incoming_no is stored trimmed', async () => {
      const { poId, lineId } = await setupLine();
      const res = await postReceipt(poId, lineId, { received_qty: 1, incoming_no: '  4521  ' });
      expect(res.status).toBe(201);
      const { rows } = await db.execute({
        sql: 'SELECT incoming_no FROM outbound_po_line_receipts WHERE id = ?',
        args: [res.body.id],
      });
      expect(rows[0].incoming_no).toBe('4521');
    });

    test('PATCH cannot clear an existing billed rate', async () => {
      const { poId, lineId } = await setupLine();
      const created = await postReceipt(poId, lineId, { received_qty: 1 });
      const res = await request(app)
        .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`).send({ received_rate: null });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Billed Rate is required/);
    });

    test('PATCH that touches only bill_no does not force the other fields', async () => {
      const { poId, lineId } = await setupLine();
      const created = await postReceipt(poId, lineId, { received_qty: 1 });
      const res = await request(app)
        .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`).send({ bill_no: 'B-EDIT' });
      expect(res.status).toBe(200);
    });

    test.each([
      ['omitted', {}],
      ['empty string', { bill_no: '' }],
      ['null', { bill_no: null }],
      ['whitespace only', { bill_no: '   ' }],
    ])('rejects a receipt whose bill no is %s', async (_label, patch) => {
      const { poId, lineId } = await setupLine();
      const res = await rawPost(poId, lineId, {
        received_qty: 1, received_rate: 10, checked_by: warehousePocId, warehouse_id: panchalId, ...patch,
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Bill No is required/);
    });

    test('PATCH cannot clear a bill no the receipt already has', async () => {
      const { poId, lineId } = await setupLine();
      const created = await postReceipt(poId, lineId, { received_qty: 1, bill_no: 'B-KEEP' });
      const res = await request(app)
        .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`).send({ bill_no: '' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Bill No is required/);
    });

    // The legacy-editability guarantee. Migration 053 synthesized one receipt
    // per pre-existing line with bill_no NULL, because no bill was ever
    // recorded for them — 20 such rows exist in production. Making Bill No
    // mandatory must not strand them: an edit that doesn't mention bill_no has
    // to keep working, or fixing an unrelated typo becomes impossible without
    // inventing a bill number.
    test('PATCH on a receipt with no bill no succeeds when it does not touch bill_no', async () => {
      const { poId, lineId } = await setupLine();
      const created = await postReceipt(poId, lineId, { received_qty: 1 });
      await db.execute({
        sql: 'UPDATE outbound_po_line_receipts SET bill_no = NULL WHERE id = ?',
        args: [created.body.id],
      });

      const res = await request(app)
        .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`).send({ incoming_no: '77' });
      expect(res.status).toBe(200);

      const { rows } = await db.execute({
        sql: 'SELECT bill_no, incoming_no FROM outbound_po_line_receipts WHERE id = ?',
        args: [created.body.id],
      });
      expect(rows[0].incoming_no).toBe('77');
      expect(rows[0].bill_no).toBeNull();
    });

    // The same guarantee for an Incoming No from before it was digits only
    // (2026-12-19): an edit that leaves it alone keeps working, one that sends
    // it must send a number, and it is flagged until then.
    test('a receipt with an older non-numeric incoming_no is flagged, editable without it, and fixed with a number', async () => {
      const { poId, lineId } = await setupLine();
      const created = await postReceipt(poId, lineId, { received_qty: 1 });
      await db.execute({
        sql: "UPDATE outbound_po_line_receipts SET incoming_no = '01/july' WHERE id = ?",
        args: [created.body.id],
      });
      const patch = (body) => request(app)
        .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`).send(body);
      const flagsOf = async () => (await request(app).get(`/api/outbound-pos/${poId}`)
        .set('Authorization', `Bearer ${token}`)).body.lines[0].receipts[0].flags;

      expect(await flagsOf()).toContain('non_numeric_incoming_no');
      expect((await patch({ received_qty: 2 })).status).toBe(200);
      const kept = await patch({ incoming_no: '01/july' });
      expect(kept.status).toBe(400);
      expect(kept.body.message).toBe('Incoming No must be a number (digits only)');
      expect((await patch({ incoming_no: '1' })).status).toBe(200);
      expect(await flagsOf()).not.toContain('non_numeric_incoming_no');
    });
  });

  // Migration 107: goods that never reach the Stitching page have no stage,
  // but they land in one of our warehouses, and the receipt says which. A
  // stitching receipt's warehouse follows from its stage instead, so it stores
  // none of its own.
  describe('Non-stitching receipts name a warehouse', () => {
    async function packagingLine(qty = 100) {
      const vendor = await createVendor();
      const created = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty })] });
      const [lineId] = await lineIdsOf(created.body.id);
      return { poId: created.body.id, lineId };
    }
    const rawPost = (poId, lineId, body) => request(app)
      .post(`/api/outbound-pos/${poId}/lines/${lineId}/receipts`)
      .set('Authorization', `Bearer ${token}`).send(body);
    const patchOne = (poId, lineId, receiptId, body) => request(app)
      .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${receiptId}`)
      .set('Authorization', `Bearer ${token}`).send(body);
    const getLine = async (poId) => (await request(app).get(`/api/outbound-pos/${poId}`)
      .set('Authorization', `Bearer ${token}`)).body.lines[0];
    const storedWarehouse = async (receiptId) => {
      const { rows } = await db.execute({
        sql: 'SELECT warehouse_id FROM outbound_po_line_receipts WHERE id = ?', args: [receiptId],
      });
      return rows[0].warehouse_id == null ? null : Number(rows[0].warehouse_id);
    };
    // A warehouse of our own, by SQL: goods off the Stitching page need no
    // prefix, so none is minted, and no other suite's prefix choice moves.
    const newWarehouse = async ({ active = true } = {}) => {
      const tag = uid();
      // The code is UNIQUE and short, so it takes the counter half of the uid --
      // the timestamp half is the same for every call in a run.
      const { rows } = await db.execute({
        sql: 'INSERT INTO warehouses (name, code, is_active) VALUES (?, ?, ?) RETURNING id, name',
        args: [`Swastik ${tag}`, `SW${tag.split('-')[1]}`, active ? 1 : 0],
      });
      return { id: Number(rows[0].id), name: rows[0].name };
    };
    const body = (overrides = {}) => ({
      received_qty: 1, received_rate: 10, bill_no: `B-${uid()}`, checked_by: warehousePocId, ...overrides,
    });

    test('a new receipt must name one, ahead of every other field', async () => {
      const { poId, lineId } = await packagingLine();
      for (const missing of [{}, { warehouse_id: '' }, { warehouse_id: null }]) {
        const res = await rawPost(poId, lineId, body(missing));
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Warehouse is required');
      }
      // Checked first -- before Received Qty and the Billed Rate.
      const bare = await rawPost(poId, lineId, { received_qty: 0 });
      expect(bare.status).toBe(400);
      expect(bare.body.message).toBe('Warehouse is required');
    });

    test('it must exist and be active', async () => {
      const { poId, lineId } = await packagingLine();
      const nowhere = await rawPost(poId, lineId, body({ warehouse_id: 999999 }));
      expect(nowhere.status).toBe(400);
      expect(nowhere.body.message).toBe('Warehouse not found');

      const retired = await newWarehouse({ active: false });
      const refused = await rawPost(poId, lineId, body({ warehouse_id: retired.id }));
      expect(refused.status).toBe(400);
      expect(refused.body.message).toBe(`${retired.name} is no longer active — pick another warehouse`);
    });

    test('it is stored, shown by name, audited, and a stage is still refused', async () => {
      const { poId, lineId } = await packagingLine();
      const swastik = await newWarehouse();
      const created = await rawPost(poId, lineId, body({ warehouse_id: swastik.id }));
      expect(created.status).toBe(201);
      expect(await storedWarehouse(created.body.id)).toBe(swastik.id);

      const receipt = (await getLine(poId)).receipts[0];
      expect(Number(receipt.warehouse_id)).toBe(swastik.id);
      expect(receipt.warehouse_name).toBe(swastik.name);
      expect(receipt.flags).not.toContain('missing_warehouse');

      const history = await auditFor('outbound_po_line', lineId);
      expect(history.body.some(r => r.action_type === 'OUTBOUND_PO_LINE_RECEIPT_CREATE'
        && r.description.includes(`received at ${swastik.name}`))).toBe(true);

      // Packaging travels no stage chain -- naming a warehouse does not change that.
      const staged = await rawPost(poId, lineId, body({ warehouse_id: swastik.id, incoming_stage: 'Warehouse' }));
      expect(staged.status).toBe(400);
      expect(staged.body.message).toBe('Only articles that go through Stitching travel the Stitching stages');
    });

    test('moving it to another warehouse is audited by name', async () => {
      const { poId, lineId } = await packagingLine();
      const swastik = await newWarehouse();
      const created = await rawPost(poId, lineId, body({ warehouse_id: panchalId }));
      const moved = await patchOne(poId, lineId, created.body.id, { warehouse_id: swastik.id });
      expect(moved.status).toBe(200);
      expect(await storedWarehouse(created.body.id)).toBe(swastik.id);

      const history = await auditFor('outbound_po_line', lineId);
      const update = history.body.find(r => r.action_type === 'OUTBOUND_PO_LINE_RECEIPT_UPDATE');
      expect(update.changes).toEqual(expect.arrayContaining([
        expect.objectContaining({ field: 'warehouse', old: 'Panchal', new: swastik.name }),
      ]));

      // An edit cannot blank it.
      const cleared = await patchOne(poId, lineId, created.body.id, { warehouse_id: '' });
      expect(cleared.status).toBe(400);
      expect(cleared.body.message).toBe('Warehouse is required');
    });

    test('a warehouse retired since keeps its goods through an unrelated edit', async () => {
      const { poId, lineId } = await packagingLine();
      const swastik = await newWarehouse();
      const created = await rawPost(poId, lineId, body({ warehouse_id: swastik.id }));
      await db.execute({ sql: 'UPDATE warehouses SET is_active = 0 WHERE id = ?', args: [swastik.id] });

      // Restated, as the form does on every save -- kept, not refused.
      const edited = await patchOne(poId, lineId, created.body.id, { warehouse_id: swastik.id, note: 'Recounted' });
      expect(edited.status).toBe(200);
      expect(await storedWarehouse(created.body.id)).toBe(swastik.id);
      // Not restated at all -- an API caller's edit -- also leaves it alone.
      expect((await patchOne(poId, lineId, created.body.id, { note: 'Again' })).status).toBe(200);
      expect(await storedWarehouse(created.body.id)).toBe(swastik.id);
    });

    test('an older receipt with none is flagged until an edit names one', async () => {
      const { poId, lineId } = await packagingLine();
      const created = await rawPost(poId, lineId, body({ warehouse_id: panchalId }));
      await db.execute({
        sql: 'UPDATE outbound_po_line_receipts SET warehouse_id = NULL WHERE id = ?', args: [created.body.id],
      });
      const flagged = await getLine(poId);
      expect(flagged.receipts[0].flags).toContain('missing_warehouse');
      expect(flagged.flags).toContain('missing_warehouse');
      const listed = await request(app).get('/api/outbound-pos').query({ flag: 'missing_warehouse' })
        .set('Authorization', `Bearer ${token}`);
      expect(listed.body.rows.some(p => p.id === poId)).toBe(true);

      // An edit that does not send it still saves -- the form always sends it.
      expect((await patchOne(poId, lineId, created.body.id, { note: 'Unrelated' })).status).toBe(200);
      expect((await getLine(poId)).receipts[0].flags).toContain('missing_warehouse');

      expect((await patchOne(poId, lineId, created.body.id, { warehouse_id: panchalId })).status).toBe(200);
      const fixed = await getLine(poId);
      expect(fixed.receipts[0].flags).not.toContain('missing_warehouse');
      expect(fixed.flags).not.toContain('missing_warehouse');
    });

    test('a stitching receipt stores none of its own -- its warehouse follows from its stage', async () => {
      const vendor = await createVendor([{ category: 'Raw Material', item_name: 'Handkerchief - Cloth Fabrics' }]);
      const po = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty: 100 })] });
      const [lineId] = await lineIdsOf(po.body.id);
      const created = await rawPost(po.body.id, lineId, body({
        received_qty: 50, incoming_no: gateNo(), incoming_stage: 'Processing', qty_in_metres: 200,
        warehouse_id: panchalId, stage_party_name: holderName,
      }));
      expect(created.status).toBe(201);
      expect(await storedWarehouse(created.body.id)).toBeNull();
      const receipt = (await getLine(po.body.id)).receipts[0];
      expect(receipt.warehouse_id).toBeNull();
      expect(receipt.flags).not.toContain('missing_warehouse');

      // One left behind from before its article was ticked is cleared by the next edit.
      await db.execute({
        sql: 'UPDATE outbound_po_line_receipts SET warehouse_id = ? WHERE id = ?', args: [panchalId, created.body.id],
      });
      expect((await patchOne(po.body.id, lineId, created.body.id, { note: 'Ticked since' })).status).toBe(200);
      expect(await storedWarehouse(created.body.id)).toBeNull();
    });
  });

  describe('Closed-line receipt gate', () => {
    async function setupLine(qty = 5) {
      const vendor = await createVendor();
      const created = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty })] });
      const [lineId] = await lineIdsOf(created.body.id);
      return { poId: created.body.id, lineId };
    }

    test('a line closed by receipts refuses a further receipt', async () => {
      const { poId, lineId } = await setupLine(5);
      expect((await postReceipt(poId, lineId, { received_qty: 5 })).status).toBe(201);
      const res = await postReceipt(poId, lineId, { received_qty: 1 });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/already Closed/);
    });

    test('a line closed purely by short refuses a receipt', async () => {
      const { poId, lineId } = await setupLine(5);
      await request(app).patch(`/api/outbound-pos/${poId}/lines/${lineId}`)
        .set('Authorization', `Bearer ${token}`).send({ short: 5 });
      const res = await postReceipt(poId, lineId, { received_qty: 1 });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/already Closed/);
    });

    test('a partially received line still accepts more receipts', async () => {
      const { poId, lineId } = await setupLine(5);
      expect((await postReceipt(poId, lineId, { received_qty: 2 })).status).toBe(201);
      expect((await postReceipt(poId, lineId, { received_qty: 2 })).status).toBe(201);
    });
  });

  // Fabric is the only thing that travels the Stitching stages, it is bought in
  // taga and worked in metres, and a delivery that does not match what was
  // outstanding has to say what is being done about it. All three are properties
  // of the RECEIPT, so they live together here.
  describe('Fabric receipts', () => {
    async function fabricLine(qty = 100) {
      const vendor = await createVendor([
        { category: 'Raw Material', item_name: 'Handkerchief - Cloth Fabrics' },
      ]);
      const created = await createPO({
        vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty, rate: 10 })],
      });
      const [lineId] = await lineIdsOf(created.body.id);
      return { poId: created.body.id, lineId };
    }

    async function packagingLine(qty = 100) {
      const vendor = await createVendor();
      const created = await createPO({
        vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty, rate: 10 })],
      });
      const [lineId] = await lineIdsOf(created.body.id);
      return { poId: created.body.id, lineId };
    }

    const fabricBody = (overrides = {}) => ({
      received_qty: 100, received_rate: 10, bill_no: `B-${uid()}`, checked_by: warehousePocId,
      incoming_no: gateNo(), incoming_stage: 'Processing', qty_in_metres: 400,
      ...overrides,
    });

    const getPO = (poId) => request(app).get(`/api/outbound-pos/${poId}`)
      .set('Authorization', `Bearer ${token}`);
    const lineOf = async (poId) => (await getPO(poId)).body.lines[0];

    // THE STAGE PARTY (115): who holds the goods at Processing, Stitching or
    // Packing -- the party whose book the Incoming No is in. Its Inc No code
    // prints before the number, so it must have one.
    describe('the Stage Party', () => {
      const partyApi = (body) => request(app).post('/api/configurations/stitching-parties')
        .set('Authorization', `Bearer ${token}`).send(body);
      const code = () => `Q${Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('')}`;
      const patch = (poId, lineId, id, body) => request(app)
        .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${id}`)
        .set('Authorization', `Bearer ${token}`).send(body);
      // The challan test below leaves a stitching_entries row pointing at its
      // receipt, which would block the next test's reset of the receipts table.
      afterEach(async () => { await db.execute('DELETE FROM stitching_entries'); });

      test('is required at a job-work stage, checked straight after the stage', async () => {
        const { poId, lineId } = await fabricLine();
        const res = await postReceipt(poId, lineId, fabricBody({ stage_party_name: '', received_qty: '' }));
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Stage Party is required');
      });

      test('must be a known, active party, tagged for the stage, with an Inc No code', async () => {
        const { poId, lineId } = await fabricLine();
        const at = async (name) => (await postReceipt(poId, lineId, fabricBody({ stage_party_name: name }))).body.message;
        expect(await at(`Nobody ${uid()}`)).toBe('Stage Party not found');

        const stitcher = (await partyApi({ name: `Stitcher ${uid()}`, inc_code: code(), uses: ['Stitching'] })).body;
        expect(await at(stitcher.name)).toBe(`${stitcher.name} does not work at Processing`);

        const uncoded = (await partyApi({ name: `Dyer ${uid()}`, uses: ['Processing'] })).body;
        expect(await at(uncoded.name))
          .toBe(`${uncoded.name} has no Inc No code — set one in Admin → Purchase Config → Stitching Parties`);

        const retired = (await partyApi({ name: `Gone ${uid()}`, inc_code: code(), uses: ['Processing'] })).body;
        await request(app).delete(`/api/configurations/stitching-parties/${retired.id}`)
          .set('Authorization', `Bearer ${token}`);
        expect(await at(retired.name)).toBe(`${retired.name} is no longer active — pick another party`);
      });

      test('is stored in the master spelling and prints its code before the number', async () => {
        const { poId, lineId } = await fabricLine();
        const vm = (await partyApi({ name: `Vicky ${uid()}`, inc_code: code(), uses: ['Packing'] })).body;
        const no = gateNo();
        const res = await postReceipt(poId, lineId, fabricBody({
          incoming_stage: 'Packing', incoming_no: no, received_dozens: 20, fresh_dozens: 20,
          stage_party_name: vm.name.toUpperCase(),
        }));
        expect(res.status).toBe(201);
        const receipt = (await lineOf(poId)).receipts[0];
        expect(receipt.stage_party_name).toBe(vm.name);
        expect(receipt.incoming_label).toBe(`${vm.inc_code}-${no}`);
        expect(receipt.challans_out).toBe(0);
      });

      test('is refused anywhere but a job-work stage', async () => {
        const { poId, lineId } = await fabricLine();
        const res = await postReceipt(poId, lineId, fabricBody({
          incoming_stage: 'Warehouse', warehouse_id: panchalId, received_dozens: 20, fresh_dozens: 20,
          stage_party_name: holderName,
        }));
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('A Stage Party applies only at Processing, Stitching or Packing');
      });

      test('an edit restating the party it holds keeps it, even one retired since', async () => {
        const { poId, lineId } = await fabricLine();
        const p = (await partyApi({ name: `Keep ${uid()}`, inc_code: code(), uses: ['Processing'] })).body;
        const created = await postReceipt(poId, lineId, fabricBody({ stage_party_name: p.name }));
        await request(app).delete(`/api/configurations/stitching-parties/${p.id}`)
          .set('Authorization', `Bearer ${token}`);
        const res = await patch(poId, lineId, created.body.id, {
          incoming_stage: 'Processing', stage_party_name: p.name, bill_no: 'B-NEW',
        });
        expect(res.status).toBe(200);
      });

      test('is changed on the Stitching page once a challan has gone out of the lot', async () => {
        const { poId, lineId } = await fabricLine();
        const created = await postReceipt(poId, lineId, fabricBody());
        const other = (await partyApi({ name: `Other ${uid()}`, inc_code: code(), uses: ['Processing'] })).body;
        const before = await patch(poId, lineId, created.body.id, { incoming_stage: 'Processing', stage_party_name: other.name });
        expect(before.status).toBe(200);

        const challan = await request(app).post('/api/stitching').set('Authorization', `Bearer ${token}`).send({
          parent_src: 'receipt', parent_id: created.body.id, party_name: other.name, challan_no: `CH-${uid()}`,
          challan_type: 'Fresh', sent_qty: 100, received_qty: 100, received_dozens: 40,
        });
        expect(challan.status).toBe(201);
        expect((await lineOf(poId)).receipts[0].challans_out).toBe(1);

        const locked = await patch(poId, lineId, created.body.id, { incoming_stage: 'Processing', stage_party_name: holderName });
        expect(locked.status).toBe(400);
        expect(locked.body.message).toBe('This lot has challans out of it — change its Stage Party on the Stitching page');
      });
    });

    describe('what a fabric receipt must carry', () => {
      test('stage, incoming no and metres are all required', async () => {
        const { poId, lineId } = await fabricLine();
        for (const [omit, message] of [
          ['incoming_stage', /Stage is required/],
          ['incoming_no', /Incoming No is required/],
          ['qty_in_metres', /Qty in metres is required/],
        ]) {
          const res = await postReceipt(poId, lineId, fabricBody({ [omit]: '' }));
          expect(res.status).toBe(400);
          expect(res.body.message).toMatch(message);
        }
      });

      test('the stage picks the prefix — the client never names one', async () => {
        const { poId, lineId } = await fabricLine();
        // Packed is one of the two stages that count pieces, so the delivery
        // carries a dozen count as well as its metres.
        const created = await postReceipt(poId, lineId,
          fabricBody({ incoming_stage: 'Packing', received_dozens: 20, fresh_dozens: 20 }));
        expect(created.status).toBe(201);
        const receipt = (await lineOf(poId)).receipts[0];
        expect(receipt.incoming_stage).toBe('Packing');
        expect(receipt.incoming_prefix).toBeTruthy();
        expect(receipt.received_dozens).toBe(20);
      });

      // Migration 081 made Panchal receivable: fabric can be bought straight
      // into the warehouse. 091 made Third Party receivable too -- goods sold on
      // without entering our stock -- on the terms a challan into it meets.
      test('Panchal and Third Party are both receivable', async () => {
        const { poId, lineId } = await fabricLine();
        // Panchal counts pieces now, so a receipt straight into the warehouse
        // carries a dozen count exactly as one at Stitched or Packed does.
        const ok = await postReceipt(poId, lineId, fabricBody({
          incoming_stage: 'Warehouse', received_dozens: 20, fresh_dozens: 20,
        }));
        expect(ok.status).toBe(201);

        const { poId: p2, lineId: l2 } = await fabricLine();
        const sold = await postReceipt(p2, l2, fabricBody({
          incoming_stage: 'Third Party', incoming_no: '', fresh_dozens: 20, outbound_bill_no: `OB-${uid()}`,
        }));
        expect(sold.status).toBe(201);
      });

      test('dozens are required when the goods arrive already made up', async () => {
        const { poId, lineId } = await fabricLine();
        const res = await postReceipt(poId, lineId, fabricBody({ incoming_stage: 'Stitching' }));
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/Dozens Received is required/);
      });

      test('an unknown stage is refused', async () => {
        const { poId, lineId } = await fabricLine();
        const res = await postReceipt(poId, lineId, fabricBody({ incoming_stage: 'Nowhere' }));
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/Stage must be one of/);
      });

      // Third Party is where material LEAVES us. A receipt straight into it is a
      // sale on the day it arrives: no incoming number (nothing arrives), our
      // outbound bill, and a Warehouse POC who checked it -- the challan's terms,
      // in the challan's words.
      test('a Third Party receipt takes our outbound bill and a checker, never an incoming no', async () => {
        const { poId, lineId } = await fabricLine();
        const base = { incoming_stage: 'Third Party', incoming_no: '', fresh_dozens: 20 };

        const withNo = await postReceipt(poId, lineId, fabricBody({ ...base, incoming_no: '9', outbound_bill_no: 'OB-1' }));
        expect(withNo.status).toBe(400);
        expect(withNo.body.message).toBe('Third Party takes no Incoming No — nothing arrives there');

        const noBill = await postReceipt(poId, lineId, fabricBody(base));
        expect(noBill.status).toBe(400);
        expect(noBill.body.message).toBe('Outbound Bill No is required when sending to a third party');

        const { rows: [untagged] } = await db.execute(`SELECT id FROM users
          WHERE id NOT IN (SELECT user_id FROM user_roles WHERE role = 'Warehouse_POC') LIMIT 1`);
        const badChecker = await postReceipt(poId, lineId,
          fabricBody({ ...base, outbound_bill_no: 'OB-1', checked_by: untagged.id }));
        expect(badChecker.status).toBe(400);
        expect(badChecker.body.message).toBe('Checked By must be a user tagged Warehouse_POC');

        const bill = `OB-${uid()}`;
        const ok = await postReceipt(poId, lineId, fabricBody({ ...base, outbound_bill_no: bill }));
        expect(ok.status).toBe(201);
        const receipt = (await lineOf(poId)).receipts[0];
        expect(receipt).toMatchObject({
          incoming_stage: 'Third Party', direct_stage: 'Third Party', outbound_bill_no: bill,
          incoming_no: null, incoming_prefix: null, received_dozens: 20,
        });
        // No incoming number by design, so it is not flagged as missing one.
        expect(receipt.flags).toEqual([]);
      });

      test('an outbound bill on anything but a sale is refused', async () => {
        const { poId, lineId } = await fabricLine();
        const res = await postReceipt(poId, lineId, fabricBody({ outbound_bill_no: 'OB-1' }));
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Outbound Bill No applies only to goods sold to a third party');
      });

      test('metres are kept apart from the taga delivered', async () => {
        const { poId, lineId } = await fabricLine();
        await postReceipt(poId, lineId, fabricBody({ received_qty: 7, qty_in_metres: 355.5 }));
        const receipt = (await lineOf(poId)).receipts[0];
        expect(receipt.received_qty).toBe(7);
        expect(receipt.qty_in_metres).toBe(355.5);
      });
    });

    const patchReceipt = (poId, lineId, receiptId, body) => request(app)
      .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${receiptId}`)
      .set('Authorization', `Bearer ${token}`)
      .send(withParty(body));

    // Goods received straight into a warehouse (Panchal, here) are checked in
    // by a Warehouse POC, exactly as a challan into one is -- the second of the
    // two checker stages, Third Party being the first (above).
    describe('Checked By at the checker stages', () => {
      const untaggedUser = async () => (await db.execute(`SELECT id FROM users
        WHERE id NOT IN (SELECT user_id FROM user_roles WHERE role = 'Warehouse_POC') LIMIT 1`)).rows[0].id;
      const panchalBody = (overrides = {}) => fabricBody({
        incoming_stage: 'Warehouse', warehouse_id: panchalId, received_dozens: 20, fresh_dozens: 20, ...overrides,
      });
      const storedChecker = async (receiptId) => (await db.execute({
        sql: 'SELECT checked_by FROM outbound_po_line_receipts WHERE id = ?', args: [receiptId],
      })).rows[0].checked_by;

      test('a Panchal receipt needs a Warehouse POC, in the challan\'s words', async () => {
        const { poId, lineId } = await fabricLine();

        const missing = await postReceipt(poId, lineId, panchalBody({ checked_by: '' }));
        expect(missing.status).toBe(400);
        expect(missing.body.message).toBe('Checked By is required');

        const untagged = await postReceipt(poId, lineId, panchalBody({ checked_by: await untaggedUser() }));
        expect(untagged.status).toBe(400);
        expect(untagged.body.message).toBe('Checked By must be a user tagged Warehouse_POC');

        const ok = await postReceipt(poId, lineId, panchalBody());
        expect(ok.status).toBe(201);
        const receipt = (await lineOf(poId)).receipts[0];
        expect(Number(receipt.checked_by)).toBe(warehousePocId);
        expect(receipt.checked_by_name).toBeTruthy();
      });

      test('a receipt at Stitching takes no checker', async () => {
        const { poId, lineId } = await fabricLine();
        const res = await postReceipt(poId, lineId, fabricBody({ incoming_stage: 'Stitching', received_dozens: 20 }));
        expect(res.status).toBe(201);
        expect(await storedChecker(res.body.id)).toBeNull();
      });

      // A receipt taken before this change holds whoever typed it. Moving it
      // into Panchal must not let that name pass as the checker -- even when it
      // happens to be a Warehouse POC.
      test('moving into Panchal asks for a checker afresh, and moving out clears it', async () => {
        const { poId, lineId } = await fabricLine();
        const created = await postReceipt(poId, lineId, fabricBody({ incoming_stage: 'Stitching', received_dozens: 20 }));
        expect(created.status).toBe(201);
        await db.execute({
          sql: 'UPDATE outbound_po_line_receipts SET checked_by = ? WHERE id = ?',
          args: [warehousePocId, created.body.id],
        });

        const noChecker = await patchReceipt(poId, lineId, created.body.id, {
          incoming_stage: 'Warehouse', warehouse_id: panchalId, fresh_dozens: 20,
        });
        expect(noChecker.status).toBe(400);
        expect(noChecker.body.message).toBe('Checked By is required');

        const moved = await patchReceipt(poId, lineId, created.body.id, {
          incoming_stage: 'Warehouse', warehouse_id: panchalId, fresh_dozens: 20, checked_by: warehousePocId,
        });
        expect(moved.status).toBe(200);
        expect(Number(await storedChecker(created.body.id))).toBe(warehousePocId);

        const back = await patchReceipt(poId, lineId, created.body.id, { incoming_stage: 'Stitching', received_dozens: 20 });
        expect(back.status).toBe(200);
        expect(await storedChecker(created.body.id)).toBeNull();
      });

      // An older Panchal receipt may hold someone who is not a Warehouse POC.
      // It is left alone: an edit that does not touch the checker still saves,
      // and one that names a checker is held to the rule.
      test('an older Panchal receipt with a non-POC checker still takes an unrelated edit', async () => {
        const { poId, lineId } = await fabricLine();
        const created = await postReceipt(poId, lineId, panchalBody());
        expect(created.status).toBe(201);
        const untagged = await untaggedUser();
        await db.execute({
          sql: 'UPDATE outbound_po_line_receipts SET checked_by = ? WHERE id = ?',
          args: [untagged, created.body.id],
        });

        const note = await patchReceipt(poId, lineId, created.body.id, { note: 'Recounted' });
        expect(note.status).toBe(200);
        expect(Number(await storedChecker(created.body.id))).toBe(untagged);

        const restated = await patchReceipt(poId, lineId, created.body.id, { checked_by: untagged });
        expect(restated.status).toBe(400);
        expect(restated.body.message).toBe('Checked By must be a user tagged Warehouse_POC');

        const fixed = await patchReceipt(poId, lineId, created.body.id, { checked_by: warehousePocId });
        expect(fixed.status).toBe(200);
        expect(Number(await storedChecker(created.body.id))).toBe(warehousePocId);
      });
    });

    // Migration 089. Fabric bought in at Packing or Panchal arrives graded, the
    // same split a challan into those stages carries, and Dozens Received is
    // the sum of the three.
    describe('grades on goods bought in at Packing or Panchal', () => {
      test('the grades are required there, and Dozens Received is their sum', async () => {
        const { poId, lineId } = await fabricLine();
        const missing = await postReceipt(poId, lineId,
          fabricBody({ incoming_stage: 'Packing', received_dozens: 20 }));
        expect(missing.status).toBe(400);
        expect(missing.body.message).toBe('Enter the dozens for at least one grade');

        const ok = await postReceipt(poId, lineId, fabricBody({
          incoming_stage: 'Packing', fresh_dozens: 12, second_dozens: 6, third_dozens: 2,
        }));
        expect(ok.status).toBe(201);
        const receipt = (await lineOf(poId)).receipts[0];
        expect([receipt.fresh_dozens, receipt.second_dozens, receipt.third_dozens]).toEqual([12, 6, 2]);
        expect(receipt.received_dozens).toBe(20);
      });

      test('a total that disagrees with the grades is refused', async () => {
        const { poId, lineId } = await fabricLine();
        const res = await postReceipt(poId, lineId, fabricBody({
          incoming_stage: 'Warehouse', received_dozens: 25, fresh_dozens: 20,
        }));
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Fresh + Second + Third must add up to Dozens Received');
      });

      test('grades are refused at any other stage', async () => {
        const { poId, lineId } = await fabricLine();
        const res = await postReceipt(poId, lineId, fabricBody({
          incoming_stage: 'Stitching', received_dozens: 20, fresh_dozens: 20,
        }));
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/only recorded on fabric received at Packing, Warehouse/);
      });

      test('an edit replaces the grades, and moving off a graded stage drops them', async () => {
        const { poId, lineId } = await fabricLine();
        const created = await postReceipt(poId, lineId,
          fabricBody({ incoming_stage: 'Packing', fresh_dozens: 10 }));
        const edited = await patchReceipt(poId, lineId, created.body.id,
          { fresh_dozens: 5, second_dozens: 5, third_dozens: 3 });
        expect(edited.status).toBe(200);
        let receipt = (await lineOf(poId)).receipts[0];
        expect([receipt.fresh_dozens, receipt.second_dozens, receipt.third_dozens]).toEqual([5, 5, 3]);
        expect(receipt.received_dozens).toBe(13);

        await patchReceipt(poId, lineId, created.body.id, { incoming_stage: 'Stitching', received_dozens: 13 });
        receipt = (await lineOf(poId)).receipts[0];
        expect([receipt.fresh_dozens, receipt.second_dozens, receipt.third_dozens]).toEqual([0, 0, 0]);
        expect(receipt.received_dozens).toBe(13);
      });
    });

    // A receipt asks only for what its UM does not already say: a quantity in
    // dozens IS the dozens, one in pieces is twelve to the dozen, one in metres
    // IS the metres. Goods bought in dozens or pieces are made up -- no metres,
    // and they skip Processing. The UM decides this, not a setting on the item.
    describe('Receipts that read their UM', () => {
      const disposable = [];

      // A one-line PO for a fresh stitching article in this unit metric, under
      // a category unique to the test so cleanup never touches seeded taxonomy.
      async function typedLine({ um, qty = 1000 }) {
        const category = `Cat ${uid()}`;
        const item_name = `Item ${uid()}`;
        disposable.push(category);
        const product = await request(app).post('/api/configurations/outbound-products')
          .set('Authorization', `Bearer ${token}`)
          .send({ category, item_name, unit_metric: um, goes_to_stitching: true });
        expect(product.status).toBe(201);
        await request(app).post('/api/packaging-raw-materials')
          .set('Authorization', `Bearer ${token}`)
          .send({ category, item_name, unit_metric: um });
        const vendor = await createVendor([{ category, item_name }]);
        const created = await createPO({
          vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty, rate: 10 })],
        });
        expect(created.status).toBe(201);
        const [lineId] = await lineIdsOf(created.body.id);
        return { poId: created.body.id, lineId };
      }

      // What the form sends once the UM has answered the metres and the dozens.
      const plainBody = (overrides = {}) => ({
        received_qty: 120, received_rate: 10, bill_no: `B-${uid()}`,
        incoming_no: gateNo(), incoming_stage: 'Stitching', ...overrides,
      });

      afterAll(async () => {
        for (const category of disposable) {
          await db.execute({ sql: 'DELETE FROM packaging_raw_materials WHERE category = ?', args: [category] });
        }
      });

      test('the line carries the stitching tick', async () => {
        const { poId } = await typedLine({ um: 'pcs' });
        expect((await lineOf(poId)).goes_to_stitching).toBe(1);
      });

      test('pieces: twelve to the dozen, and no metres asked', async () => {
        const { poId, lineId } = await typedLine({ um: 'pcs' });
        const res = await postReceipt(poId, lineId, plainBody({ received_qty: 120 }));
        expect(res.status).toBe(201);
        const receipt = (await lineOf(poId)).receipts[0];
        expect(receipt.received_dozens).toBe(10);
        expect(receipt.qty_in_metres).toBeNull();
      });

      test('goods bought in pieces skip Processing and carry no metres', async () => {
        const { poId, lineId } = await typedLine({ um: 'pcs' });
        const processing = await postReceipt(poId, lineId, plainBody({ incoming_stage: 'Processing' }));
        expect(processing.status).toBe(400);
        expect(processing.body.message).toBe('Processing counts metres — goods bought in dozens or pieces cannot be received there');

        const metres = await postReceipt(poId, lineId, plainBody({ qty_in_metres: 40 }));
        expect(metres.status).toBe(400);
        expect(metres.body.message).toBe('Goods bought in dozens or pieces carry no metres');
      });

      // The stage is the first answer the form asks for, so it is the first
      // error either side reports -- ahead even of a missing quantity.
      test('the stage is checked before anything else', async () => {
        const { poId, lineId } = await typedLine({ um: 'pcs' });
        const res = await postReceipt(poId, lineId, plainBody({ incoming_stage: 'Processing', received_qty: '' }));
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/Processing counts metres/);
      });

      // Any other unit means nothing in particular: the metres and the dozens
      // are both typed, as for fabric bought by the taga.
      test('another unit asks for the metres and the dozens', async () => {
        const { poId, lineId } = await typedLine({ um: 'kg' });
        const noMetres = await postReceipt(poId, lineId, plainBody());
        expect(noMetres.status).toBe(400);
        expect(noMetres.body.message).toBe('Qty in metres is required');
        const noDozens = await postReceipt(poId, lineId, plainBody({ qty_in_metres: 400 }));
        expect(noDozens.status).toBe(400);
        expect(noDozens.body.message).toBe('Dozens Received is required');
        const ok = await postReceipt(poId, lineId, plainBody({ qty_in_metres: 400, received_dozens: 8 }));
        expect(ok.status).toBe(201);
      });

      test('bought in dozens: Received Qty is the dozens, and Processing is refused', async () => {
        const { poId, lineId } = await typedLine({ um: 'Dzn' });
        const processing = await postReceipt(poId, lineId, plainBody({ incoming_stage: 'Processing', received_qty: 20 }));
        expect(processing.status).toBe(400);
        expect(processing.body.message).toBe('Processing counts metres — goods bought in dozens or pieces cannot be received there');

        const ok = await postReceipt(poId, lineId, plainBody({ received_qty: 20 }));
        expect(ok.status).toBe(201);
        const receipt = (await lineOf(poId)).receipts[0];
        expect(receipt.received_dozens).toBe(20);
        expect(receipt.qty_in_metres).toBeNull();
      });

      test('graded goods in dozens: the grades must split the Received Qty', async () => {
        const { poId, lineId } = await typedLine({ um: 'dozen' });
        const short = await postReceipt(poId, lineId,
          plainBody({ incoming_stage: 'Packing', received_qty: 20, fresh_dozens: 15 }));
        expect(short.status).toBe(400);
        expect(short.body.message).toBe('Fresh + Second + Third must add up to 20 dozen');

        const ok = await postReceipt(poId, lineId,
          plainBody({ incoming_stage: 'Packing', received_qty: 20, fresh_dozens: 15, second_dozens: 5 }));
        expect(ok.status).toBe(201);
        expect((await lineOf(poId)).receipts[0].received_dozens).toBe(20);
      });

      test('bought in metres: Received Qty is the metres, and follows an edit', async () => {
        const { poId, lineId } = await typedLine({ um: 'mtr' });
        const created = await postReceipt(poId, lineId, plainBody({ incoming_stage: 'Processing', received_qty: 250 }));
        expect(created.status).toBe(201);
        expect((await lineOf(poId)).receipts[0].qty_in_metres).toBe(250);

        const edited = await patchReceipt(poId, lineId, created.body.id, { received_qty: 300 });
        expect(edited.status).toBe(200);
        expect((await lineOf(poId)).receipts[0].qty_in_metres).toBe(300);
      });

      test('a dozen count settled by the UM follows a corrected quantity', async () => {
        const { poId, lineId } = await typedLine({ um: 'dz' });
        const created = await postReceipt(poId, lineId, plainBody({ received_qty: 30 }));
        expect(created.status).toBe(201);
        const edited = await patchReceipt(poId, lineId, created.body.id, { received_qty: 36 });
        expect(edited.status).toBe(200);
        expect((await lineOf(poId)).receipts[0].received_dozens).toBe(36);
      });

      test('goods bought by the piece, sold straight on to a third party', async () => {
        const { poId, lineId } = await typedLine({ um: 'pcs' });
        const res = await postReceipt(poId, lineId, plainBody({
          incoming_stage: 'Third Party', incoming_no: '', received_qty: 240,
          fresh_dozens: 18, second_dozens: 2, outbound_bill_no: 'OB-RM-1',
        }));
        expect(res.status).toBe(201);
        const receipt = (await lineOf(poId)).receipts[0];
        expect(receipt).toMatchObject({ incoming_stage: 'Third Party', received_dozens: 20, outbound_bill_no: 'OB-RM-1' });
      });

      test('moving a receipt into Third Party needs the sale fields, and drops the incoming no', async () => {
        const { poId, lineId } = await typedLine({ um: 'dz' });
        const created = await postReceipt(poId, lineId, plainBody({ incoming_stage: 'Warehouse', received_qty: 10, fresh_dozens: 10 }));
        expect(created.status).toBe(201);

        const noBill = await patchReceipt(poId, lineId, created.body.id, { incoming_stage: 'Third Party', incoming_no: '' });
        expect(noBill.status).toBe(400);
        expect(noBill.body.message).toBe('Outbound Bill No is required when sending to a third party');

        const moved = await patchReceipt(poId, lineId, created.body.id, {
          incoming_stage: 'Third Party', incoming_no: '', outbound_bill_no: 'OB-MV-1', checked_by: warehousePocId,
        });
        expect(moved.status).toBe(200);
        const receipt = (await lineOf(poId)).receipts[0];
        expect(receipt).toMatchObject({ incoming_stage: 'Third Party', incoming_no: null, outbound_bill_no: 'OB-MV-1' });

        // And back out: the outbound bill belongs to the sale and goes with it.
        const back = await patchReceipt(poId, lineId, created.body.id, {
          incoming_stage: 'Warehouse', warehouse_id: panchalId, incoming_no: '42',
        });
        expect(back.status).toBe(200);
        expect((await lineOf(poId)).receipts[0]).toMatchObject({ incoming_stage: 'Warehouse', outbound_bill_no: null });
      });
    });

    describe('the receipt note', () => {
      test('a note is saved trimmed, edited with an audited diff, and capped', async () => {
        const { poId, lineId } = await packagingLine();
        const created = await postReceipt(poId, lineId, {
          received_qty: 1, received_rate: 10, note: '  Two bales wet on arrival.\nVendor informed.  ',
        });
        expect(created.status).toBe(201);
        expect((await lineOf(poId)).receipts[0].note).toBe('Two bales wet on arrival.\nVendor informed.');

        const edited = await patchReceipt(poId, lineId, created.body.id, { note: 'Dried and accepted' });
        expect(edited.status).toBe(200);
        expect((await lineOf(poId)).receipts[0].note).toBe('Dried and accepted');
        const audit = await auditFor('outbound_po_line', lineId);
        const entry = audit.body.find(e => e.action_type === 'OUTBOUND_PO_LINE_RECEIPT_UPDATE');
        expect(entry.changes.some(c => c.field === 'note' && c.new === 'Dried and accepted')).toBe(true);

        const long = await patchReceipt(poId, lineId, created.body.id, { note: 'x'.repeat(1001) });
        expect(long.status).toBe(400);
        expect(long.body.message).toBe('Note must be 1000 characters or less');
      });
    });

    describe('what a packaging receipt must not carry', () => {
      test('a stage is refused', async () => {
        const { poId, lineId } = await packagingLine();
        const res = await postReceipt(poId, lineId, {
          received_qty: 1, received_rate: 10, incoming_stage: 'Processing',
        });
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Only articles that go through Stitching travel the Stitching stages');
      });

      test('metres are refused', async () => {
        const { poId, lineId } = await packagingLine();
        const res = await postReceipt(poId, lineId, {
          received_qty: 1, received_rate: 10, qty_in_metres: 40,
        });
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/fabric articles only/i);
      });

      test('a plain numeric incoming no saves on packaging too', async () => {
        const { poId, lineId } = await packagingLine();
        const res = await postReceipt(poId, lineId, {
          received_qty: 1, received_rate: 10, incoming_no: '99',
        });
        expect(res.status).toBe(201);
      });
    });

    describe('qty difference, write-off and rollover', () => {
      // Measured against what is still OUTSTANDING, not the whole order, so a
      // part delivery does not read as a shortfall.
      test('a short delivery can be written off, which closes the line', async () => {
        const { poId, lineId } = await fabricLine(100);
        const res = await postReceipt(poId, lineId, fabricBody({
          received_qty: 60, qty_diff_action: 'write_off', qty_diff_reason: 'mill cannot supply the rest',
        }));
        expect(res.status).toBe(201);

        const detail = await getPO(poId);
        expect(detail.body.lines[0].received).toBe(60);
        expect(detail.body.lines[0].short).toBe(40);
        // received + short covers the order, so the PO rolls up to Closed.
        expect(detail.body.status).toBe('Closed');
      });

      test('the write-off is measured against what was still due, not the order', async () => {
        const { poId, lineId } = await fabricLine(100);
        await postReceipt(poId, lineId, fabricBody({ received_qty: 40 }));
        // 60 was still due and 55 turned up, so 5 is written off -- not 60.
        await postReceipt(poId, lineId, fabricBody({
          received_qty: 55, qty_diff_action: 'write_off', qty_diff_reason: 'balance short',
        }));
        const detail = await getPO(poId);
        expect(detail.body.lines[0].short).toBe(5);
        expect(detail.body.status).toBe('Closed');
      });

      test('an over delivery can be rolled over, and nothing is written off', async () => {
        const { poId, lineId } = await fabricLine(100);
        const res = await postReceipt(poId, lineId, fabricBody({
          received_qty: 110, qty_diff_action: 'rollover', qty_diff_reason: 'mill sent a full taga',
        }));
        expect(res.status).toBe(201);

        const line = await lineOf(poId);
        expect(line.received).toBe(110);
        expect(line.short).toBe(0);
      });

      test('a reason is required, and capped', async () => {
        const { poId, lineId } = await fabricLine(100);
        for (const reason of [undefined, '', '   ']) {
          const res = await postReceipt(poId, lineId, fabricBody({
            received_qty: 60, qty_diff_action: 'write_off', qty_diff_reason: reason,
          }));
          expect(res.status).toBe(400);
          expect(res.body.message).toMatch(/reason is required/i);
        }
        const long = await postReceipt(poId, lineId, fabricBody({
          received_qty: 60, qty_diff_action: 'write_off', qty_diff_reason: 'x'.repeat(301),
        }));
        expect(long.status).toBe(400);
        expect(long.body.message).toMatch(/at most 300 characters/);
      });

      // Only one box is ever offered, and the server holds to the same rule.
      test('the box has to match the difference it claims to explain', async () => {
        const { poId, lineId } = await fabricLine(100);
        const surplus = await postReceipt(poId, lineId, fabricBody({
          received_qty: 110, qty_diff_action: 'write_off', qty_diff_reason: 'wrong box',
        }));
        expect(surplus.status).toBe(400);
        expect(surplus.body.message).toMatch(/not short/i);

        const shortfall = await postReceipt(poId, lineId, fabricBody({
          received_qty: 60, qty_diff_action: 'rollover', qty_diff_reason: 'wrong box',
        }));
        expect(shortfall.status).toBe(400);
        expect(shortfall.body.message).toMatch(/not over/i);
      });

      test('an exact delivery has nothing to explain', async () => {
        const { poId, lineId } = await fabricLine(100);
        const res = await postReceipt(poId, lineId, fabricBody({
          received_qty: 100, qty_diff_action: 'write_off', qty_diff_reason: 'nothing to write off',
        }));
        expect(res.status).toBe(400);
      });

      test('an unknown action is refused', async () => {
        const { poId, lineId } = await fabricLine(100);
        const res = await postReceipt(poId, lineId, fabricBody({
          received_qty: 60, qty_diff_action: 'shrug', qty_diff_reason: 'why not',
        }));
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/must be one of/);
      });

      test('the action and its reason are kept on the receipt', async () => {
        const { poId, lineId } = await fabricLine(100);
        await postReceipt(poId, lineId, fabricBody({
          received_qty: 60, qty_diff_action: 'write_off', qty_diff_reason: 'mill cannot supply',
        }));
        const receipt = (await lineOf(poId)).receipts[0];
        expect(receipt.qty_diff_action).toBe('write_off');
        expect(receipt.qty_diff_reason).toBe('mill cannot supply');
      });
    });
  });

  describe('Exception flags', () => {
    // `approved` matters since not_approved became a flag: a PO created without
    // an approver is never "clean", so any test about clean POs must opt in.
    async function setupLine({ qty = 5, rate = 10, approved = false } = {}) {
      const vendor = await createVendor();
      const body = { vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty, rate })] };
      if (approved) { body.approved_by = adminUserId; body.approval_date = '2026-01-01'; }
      const created = await createPO(body);
      const [lineId] = await lineIdsOf(created.body.id);
      return { poId: created.body.id, lineId };
    }
    const getPO = (poId) => request(app).get(`/api/outbound-pos/${poId}`).set('Authorization', `Bearer ${token}`);
    const listPOs = (query) => request(app).get('/api/outbound-pos').query(query).set('Authorization', `Bearer ${token}`);

    // ?incoming_no= is a substring search like ?bill_no=, not the exact-match
    // integer lookup it was before the column became TEXT — so part of the number
    // finds it.
    test('?incoming_no matches on a substring, and misses when nothing contains it', async () => {
      const a = await setupLine();
      await postReceipt(a.poId, a.lineId, { received_qty: 1, incoming_no: '84521' });
      const b = await setupLine();
      await postReceipt(b.poId, b.lineId, { received_qty: 1, incoming_no: '849999' });

      const hit = await listPOs({ incoming_no: '4521', page_size: 'all' });
      const hitIds = hit.body.rows.map(r => r.id);
      expect(hitIds).toContain(a.poId);
      expect(hitIds).not.toContain(b.poId);

      const prefix = await listPOs({ incoming_no: '84', page_size: 'all' });
      const prefixIds = prefix.body.rows.map(r => r.id);
      expect(prefixIds).toEqual(expect.arrayContaining([a.poId, b.poId]));

      const miss = await listPOs({ incoming_no: 'ZZZZ', page_size: 'all' });
      expect(miss.body.rows.map(r => r.id)).not.toContain(a.poId);
    });

    test('a billed rate differing from the agreed rate flags the line and the PO', async () => {
      const { poId, lineId } = await setupLine({ rate: 10 });
      await postReceipt(poId, lineId, { received_qty: 1, received_rate: 12, incoming_no: '1' });
      const detail = await getPO(poId);
      expect(detail.body.lines[0].flags).toContain('rate_mismatch');
      const list = await listPOs({ order_no: String(poId) });
      expect(list.body.rows[0].flags).toContain('rate_mismatch');
    });

    test('a matching billed rate raises no flag', async () => {
      const { poId, lineId } = await setupLine({ rate: 10 });
      await postReceipt(poId, lineId, { received_qty: 1, received_rate: 10, incoming_no: '1' });
      const detail = await getPO(poId);
      expect(detail.body.lines[0].flags).toEqual([]);
    });

    // Pins "only meaningful when the agreed rate is present" — a blank agreed
    // rate is stored as 0 and must never raise a mismatch.
    test('a blank agreed rate never raises a rate mismatch', async () => {
      const { poId, lineId } = await setupLine({ rate: 0 });
      await postReceipt(poId, lineId, { received_qty: 1, received_rate: 12, incoming_no: '1' });
      const detail = await getPO(poId);
      expect(detail.body.lines[0].flags).not.toContain('rate_mismatch');
    });

    test('float round-trip noise does not raise a mismatch', async () => {
      const { poId, lineId } = await setupLine({ rate: 10.1 });
      await postReceipt(poId, lineId, { received_qty: 1, received_rate: 10.1, incoming_no: '1' });
      const detail = await getPO(poId);
      expect(detail.body.lines[0].flags).not.toContain('rate_mismatch');
    });

    // Line and billed rates are quoted to 3 decimal places (socks at 0.156 a
    // piece), so a difference in the third place is a real mismatch.
    test('a line rate and a billed rate take 3 decimal places, and match at 3', async () => {
      const { poId, lineId } = await setupLine({ rate: 0.156 });
      const res = await postReceipt(poId, lineId, { received_qty: 1, received_rate: 0.156, incoming_no: '1' });
      expect(res.status).toBe(201);
      const detail = await getPO(poId);
      expect(detail.body.lines[0].rate).toBe(0.156);
      expect(detail.body.lines[0].receipts[0].received_rate).toBe(0.156);
      expect(detail.body.lines[0].flags).not.toContain('rate_mismatch');
    });

    test('a billed rate off in the third decimal place flags the line', async () => {
      const { poId, lineId } = await setupLine({ rate: 0.156 });
      await postReceipt(poId, lineId, { received_qty: 1, received_rate: 0.152, incoming_no: '1' });
      expect((await getPO(poId)).body.lines[0].flags).toContain('rate_mismatch');
    });

    test('a 4th decimal place is refused, on the line and on the billed rate', async () => {
      const vendor = await createVendor();
      const line = await createPO({ vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { rate: 0.1567 })] });
      expect(line.status).toBe(400);
      expect(line.body.message).toBe('Line 1: rate can have at most 3 decimal places');

      const { poId, lineId } = await setupLine({ rate: 0.156 });
      const billed = await postReceipt(poId, lineId, { received_qty: 1, received_rate: 0.1567, incoming_no: '1' });
      expect(billed.status).toBe(400);
      expect(billed.body.message).toBe('Billed Rate can have at most 3 decimal places');
    });

    test('a receipt with no incoming number flags the line and the PO', async () => {
      const { poId, lineId } = await setupLine();
      await postReceipt(poId, lineId, { received_qty: 1 });
      const detail = await getPO(poId);
      expect(detail.body.lines[0].flags).toContain('missing_incoming_no');
      expect(detail.body.lines[0].receipts[0].flags).toContain('missing_incoming_no');
    });

    // missing_incoming_stage is FABRIC-ONLY. Only fabric travels the stage chain,
    // so a stage is meaningless on a receipt of corrugated boxes -- and without
    // that narrowing every packaging receipt ever recorded would raise it. These
    // tests therefore need a fabric line, and reach the legacy shape by clearing
    // the column, since the API will not create a fabric receipt without a stage.
    async function setupFabricLine() {
      const vendor = await createVendor([
        { category: 'Raw Material', item_name: 'Handkerchief - Bundle Fabric' },
      ]);
      const created = await createPO({
        vendor_id: vendor.body.id, lines: [lineFor(vendor.body.articles[0], { qty: 5 })],
      });
      const [lineId] = await lineIdsOf(created.body.id);
      return { poId: created.body.id, lineId };
    }

    const fabricReceipt = (poId, lineId, overrides = {}) => postReceipt(poId, lineId, {
      received_qty: 1, incoming_no: gateNo(), incoming_stage: 'Processing', qty_in_metres: 40,
      ...overrides,
    });

    const unstageReceipt = (receiptId) => db.execute({
      sql: 'UPDATE outbound_po_line_receipts SET incoming_prefix_id = NULL WHERE id = ?',
      args: [receiptId],
    });

    test('an incoming number with no stage prefix raises missing_incoming_stage', async () => {
      const { poId, lineId } = await setupFabricLine();
      const created = await fabricReceipt(poId, lineId, { incoming_no: '1001' });
      await unstageReceipt(created.body.id);
      const detail = await getPO(poId);
      const receipt = detail.body.lines[0].receipts[0];
      expect(receipt.flags).toContain('missing_incoming_stage');
      // One omission, one flag — a number IS present, so the other one is wrong.
      expect(receipt.flags).not.toContain('missing_incoming_no');
      expect(detail.body.lines[0].flags).toContain('missing_incoming_stage');
    });

    test('a receipt on a non-fabric line never raises missing_incoming_stage', async () => {
      const { poId, lineId } = await setupLine();
      await postReceipt(poId, lineId, { received_qty: 1, incoming_no: '1002' });
      const detail = await getPO(poId);
      expect(detail.body.lines[0].receipts[0].flags).not.toContain('missing_incoming_stage');
    });

    test('no incoming number at all raises only missing_incoming_no, not both', async () => {
      const { poId, lineId } = await setupLine();
      await postReceipt(poId, lineId, { received_qty: 1 });
      const detail = await getPO(poId);
      expect(detail.body.lines[0].receipts[0].flags).not.toContain('missing_incoming_stage');
    });

    test('assigning a stage clears missing_incoming_stage', async () => {
      const { poId, lineId } = await setupFabricLine();
      const created = await fabricReceipt(poId, lineId, { incoming_no: '1003' });
      await unstageReceipt(created.body.id);
      expect((await getPO(poId)).body.lines[0].receipts[0].flags).toContain('missing_incoming_stage');

      await request(app)
        .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ incoming_stage: 'Processing', stage_party_name: holderName });
      const detail = await getPO(poId);
      expect(detail.body.lines[0].receipts[0].flags).not.toContain('missing_incoming_stage');
      expect(detail.body.lines[0].receipts[0].incoming_prefix).toBeTruthy();
    });

    test('?flag=missing_incoming_stage returns only POs with an unstaged incoming number', async () => {
      const staged = await setupFabricLine();
      await fabricReceipt(staged.poId, staged.lineId, { incoming_no: '1004' });
      const unstaged = await setupFabricLine();
      const legacy = await fabricReceipt(unstaged.poId, unstaged.lineId, { incoming_no: '1005' });
      await unstageReceipt(legacy.body.id);

      const list = await listPOs({ flag: 'missing_incoming_stage', page_size: 'all' });
      const ids = list.body.rows.map(r => r.id);
      expect(ids).toContain(unstaged.poId);
      expect(ids).not.toContain(staged.poId);
    });

    // Saved before the Incoming No was digits only (2026-12-19): only a direct
    // write can make one now.
    test('?flag=non_numeric_incoming_no returns only POs with an older, non-numeric incoming number', async () => {
      const numeric = await setupLine();
      await postReceipt(numeric.poId, numeric.lineId, { received_qty: 1, incoming_no: '0349' });
      const old = await setupLine();
      const created = await postReceipt(old.poId, old.lineId, { received_qty: 1 });
      await db.execute({
        sql: "UPDATE outbound_po_line_receipts SET incoming_no = '151 (MKC-12)' WHERE id = ?",
        args: [created.body.id],
      });

      const list = await listPOs({ flag: 'non_numeric_incoming_no', page_size: 'all' });
      const ids = list.body.rows.map(r => r.id);
      expect(ids).toContain(old.poId);
      expect(ids).not.toContain(numeric.poId);
      const detail = await getPO(old.poId);
      expect(detail.body.lines[0].receipts[0].flags).toContain('non_numeric_incoming_no');
      expect(detail.body.lines[0].receipts[0].flags).not.toContain('missing_incoming_no');
    });

    // The test that would catch a regression from derived to stored flags.
    test('soft-deleting a flagged receipt clears the flag; restoring brings it back', async () => {
      const { poId, lineId } = await setupLine();
      const created = await postReceipt(poId, lineId, { received_qty: 1 });
      expect((await getPO(poId)).body.lines[0].flags).toContain('missing_incoming_no');

      await request(app).delete(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect((await getPO(poId)).body.lines[0].flags).toEqual([]);

      await request(app).post(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${created.body.id}/restore`)
        .set('Authorization', `Bearer ${token}`);
      expect((await getPO(poId)).body.lines[0].flags).toContain('missing_incoming_no');
    });

    test('filtering by flag returns only matching POs, and ?flag=none only clean ones', async () => {
      const dirty = await setupLine();
      await postReceipt(dirty.poId, dirty.lineId, { received_qty: 1 }); // no incoming_no
      const clean = await setupLine({ approved: true });
      // Genuinely clean needs a stage too — an incoming number without one
      // raises missing_incoming_stage and would keep this PO out of ?flag=none.
      await postReceipt(clean.poId, clean.lineId, {
        received_qty: 1, incoming_no: '7',
      });

      const flagged = await listPOs({ flag: 'missing_incoming_no', page_size: 'all' });
      const flaggedIds = flagged.body.rows.map(r => r.id);
      expect(flaggedIds).toContain(dirty.poId);
      expect(flaggedIds).not.toContain(clean.poId);

      const none = await listPOs({ flag: 'none', page_size: 'all' });
      const noneIds = none.body.rows.map(r => r.id);
      expect(noneIds).toContain(clean.poId);
      expect(noneIds).not.toContain(dirty.poId);
    });

    test('an empty flag filter behaves as no filter at all', async () => {
      const { poId, lineId } = await setupLine();
      await postReceipt(poId, lineId, { received_qty: 1 });
      const res = await listPOs({ flag: '', page_size: 'all' });
      expect(res.body.rows.map(r => r.id)).toContain(poId);
    });

    // Guards the WHERE clause drifting between the page query and the COUNT
    // query, which would make `total` disagree with the rows returned.
    test('paginated total matches the number of rows across pages when filtering by flag', async () => {
      for (let i = 0; i < 3; i++) {
        const s = await setupLine();
        await postReceipt(s.poId, s.lineId, { received_qty: 1 });
      }
      const paged = await listPOs({ flag: 'missing_incoming_no', page: 1, page_size: 10 });
      const all = await listPOs({ flag: 'missing_incoming_no', page_size: 'all' });
      expect(paged.body.total).toBe(all.body.rows.length);
    });

    test('a PO with no approver is flagged Not Approved, one with an approver is not', async () => {
      const unapproved = await setupLine();
      const approved = await setupLine({ approved: true });
      const list = await listPOs({ page_size: 'all' });
      const rowFor = (id) => list.body.rows.find(r => r.id === id);
      expect(rowFor(unapproved.poId).flags).toContain('not_approved');
      expect(rowFor(approved.poId).flags).not.toContain('not_approved');
    });

    // The reason not_approved is NOT wrapped in the receipt EXISTS: a PO with no
    // receipts at all would otherwise never flag, which is the exact case an
    // unapproved PO is most likely to be in.
    test('a PO with no receipts at all is still flagged Not Approved', async () => {
      const { poId } = await setupLine();
      const list = await listPOs({ order_no: String(poId) });
      expect(list.body.rows[0].flags).toEqual(['not_approved']);
    });

    test('Not Approved is PO-scoped — it never appears on a line or a receipt', async () => {
      const { poId, lineId } = await setupLine();
      await postReceipt(poId, lineId, { received_qty: 1, received_rate: 10, incoming_no: '1' });
      const detail = await getPO(poId);
      expect(detail.body.flags).toContain('not_approved');
      expect(detail.body.lines[0].flags).not.toContain('not_approved');
      expect(detail.body.lines[0].receipts[0].flags).not.toContain('not_approved');
    });

    test('?flag=not_approved returns only POs missing an approver', async () => {
      const unapproved = await setupLine();
      const approved = await setupLine({ approved: true });
      const res = await listPOs({ flag: 'not_approved', page_size: 'all' });
      const ids = res.body.rows.map(r => r.id);
      expect(ids).toContain(unapproved.poId);
      expect(ids).not.toContain(approved.poId);
    });
  });

  // The SQL predicates and their JS twins in outboundPOFlags.js are duplicated
  // on purpose; this pins them together so they cannot drift. Only receipt-
  // scoped flags have a JS twin — PO-scoped ones are covered by the
  // 'Exception flags' cases above instead.
  describe('Flag SQL/JS parity', () => {
    const { FLAGS, RECEIPT_FLAG_KEYS } = require('../src/services/outboundPOFlags');

    test('every receipt-scoped flag has a JS predicate, and no PO-scoped flag does', () => {
      const { FLAG_KEYS } = require('../src/services/outboundPOFlags');
      for (const k of FLAG_KEYS) {
        const hasJs = typeof FLAGS[k].js === 'function';
        expect(hasJs).toBe(RECEIPT_FLAG_KEYS.includes(k));
      }
    });

    // A FABRIC receipt carrying an incoming_no but no incoming_prefix_id is the
    // state every receipt written before the Stitching work is in, so it raises
    // missing_incoming_stage. The cases that are only about rate therefore pin a
    // prefix, to keep one flag's fixtures from testing another flag by accident.
    // goes_to_stitching on the line is what makes the flag applicable at all.
    //
    // The same goes for missing_warehouse the other way round (107): a receipt
    // on a line WITHOUT the tick names its own warehouse, so the cases about
    // other flags on such a line pin one (warehouse_id: 1).
    test.each([
      [{ received_rate: 12, incoming_no: '1', incoming_prefix_id: 1, warehouse_id: 1 }, { rate: 10 }, ['rate_mismatch']],
      [{ received_rate: 10, incoming_no: '1', incoming_prefix_id: 1, warehouse_id: 1 }, { rate: 10 }, []],
      [{ received_rate: 12, incoming_no: '1', incoming_prefix_id: 1, warehouse_id: 1 }, { rate: 0 }, []],
      [{ received_rate: 10, incoming_no: null, warehouse_id: 1 }, { rate: 10 }, ['missing_incoming_no']],
      [{ received_rate: 12, incoming_no: null, warehouse_id: 1 }, { rate: 10 }, ['rate_mismatch', 'missing_incoming_no']],
      [{ received_rate: null, incoming_no: '1', incoming_prefix_id: 1, warehouse_id: 1 }, { rate: 10 }, []],
      [{ received_rate: 10, incoming_no: '   ', warehouse_id: 1 }, { rate: 10 }, ['missing_incoming_no']],
      // A number with no stage behind it — the legacy shape, on fabric.
      [{ received_rate: 10, incoming_no: '1', incoming_prefix_id: null }, { rate: 10, goes_to_stitching: 1 }, ['missing_incoming_stage']],
      [{ received_rate: 12, incoming_no: '1', incoming_prefix_id: null }, { rate: 10, goes_to_stitching: 1 }, ['rate_mismatch', 'missing_incoming_stage']],
      // Booked straight into Third Party: no prefix and no incoming number by
      // design, so neither flag fires.
      [{ received_rate: 10, incoming_no: null, incoming_prefix_id: null, direct_stage: 'Third Party' }, { rate: 10, goes_to_stitching: 1 }, []],
      // The same receipt on anything that is not fabric travels no stage
      // chain, so there is no stage to be missing.
      [{ received_rate: 10, incoming_no: '1', incoming_prefix_id: null, warehouse_id: 1 }, { rate: 10 }, []],
      // No number at all raises missing_incoming_no only — one omission must not
      // light up two flags.
      [{ received_rate: 10, incoming_no: null, incoming_prefix_id: null, warehouse_id: 1 }, { rate: 10 }, ['missing_incoming_no']],
      // An Incoming No from before it was digits only (2026-12-19). Leading
      // zeros are still a number; a blank is missing, not "not a number".
      [{ received_rate: 10, incoming_no: 'IN-1', incoming_prefix_id: 1, warehouse_id: 1 }, { rate: 10 }, ['non_numeric_incoming_no']],
      [{ received_rate: 10, incoming_no: '151 (MKC-12)', incoming_prefix_id: 1, warehouse_id: 1 }, { rate: 10 }, ['non_numeric_incoming_no']],
      [{ received_rate: 10, incoming_no: '0349', incoming_prefix_id: 1, warehouse_id: 1 }, { rate: 10 }, []],
      [{ received_rate: 10, incoming_no: 'IN-1', incoming_prefix_id: null }, { rate: 10, goes_to_stitching: 1 }, ['non_numeric_incoming_no', 'missing_incoming_stage']],
      // Packaging saved before it named a warehouse (107). A separate fact from
      // the gate number, so both can fire.
      [{ received_rate: 10, incoming_no: '1', warehouse_id: null }, { rate: 10 }, ['missing_warehouse']],
      [{ received_rate: 10, incoming_no: null }, { rate: 10, goes_to_stitching: 0 }, ['missing_incoming_no', 'missing_warehouse']],
      // A stitching receipt holds none of its own -- its stage says where it is.
      [{ received_rate: 10, incoming_no: '1', incoming_prefix_id: 1, warehouse_id: null }, { rate: 10, goes_to_stitching: 1 }, []],
      // Still so once its article is unticked (2026-12-27): a receipt booked with
      // a stage is a lot for good -- by its prefix, or straight into Third Party.
      [{ received_rate: 10, incoming_no: '1', incoming_prefix_id: 1, warehouse_id: null }, { rate: 10, goes_to_stitching: 0 }, []],
      [{ received_rate: 10, incoming_no: null, incoming_prefix_id: null, direct_stage: 'Third Party', warehouse_id: null }, { rate: 10, goes_to_stitching: 0 }, []],
    ])('receipt %j against line %j yields %j', (receipt, line, expected) => {
      const actual = RECEIPT_FLAG_KEYS.filter(k => FLAGS[k].js(receipt, line));
      expect(actual.sort()).toEqual([...expected].sort());
    });
  });

  describe('Audit logging spot-checks', () => {
    test('create writes an OUTBOUND_PO_CREATE entry', async () => {
      const { po } = await createVendorAndPO();
      const res = await auditFor('outbound_po', po.body.id);
      expect(res.body.some(e => e.action_type === 'OUTBOUND_PO_CREATE')).toBe(true);
    });

    test('update writes an OUTBOUND_PO_UPDATE entry with a non-empty changes diff', async () => {
      const { po } = await createVendorAndPO({ approved_by: adminUserId });
      await patchPO(po.body.id, { po_date: '2026-04-04' });
      const res = await auditFor('outbound_po', po.body.id);
      const entry = res.body.find(e => e.action_type === 'OUTBOUND_PO_UPDATE');
      expect(entry).toBeTruthy();
      expect(entry.changes.length).toBeGreaterThan(0);
    });

    test('delete writes an OUTBOUND_PO_DELETE entry', async () => {
      const { po } = await createVendorAndPO();
      await request(app).delete(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);
      const res = await auditFor('outbound_po', po.body.id);
      expect(res.body.some(e => e.action_type === 'OUTBOUND_PO_DELETE')).toBe(true);
    });

    test('restore writes an OUTBOUND_PO_RESTORE entry', async () => {
      const { po } = await createVendorAndPO();
      await request(app).delete(`/api/outbound-pos/${po.body.id}`).set('Authorization', `Bearer ${token}`);
      await request(app).post(`/api/outbound-pos/${po.body.id}/restore`).set('Authorization', `Bearer ${token}`);
      const res = await auditFor('outbound_po', po.body.id);
      expect(res.body.some(e => e.action_type === 'OUTBOUND_PO_RESTORE')).toBe(true);
    });
  });
});

// As of migration 064 the Outbound Product List can list one (Category, Item
// Name) pair under several unit metrics -- "Raw Material / Handkerchief - Bundle
// Fabric" in both Taga and mtrs is the case this exists for. The packaging
// catalog still records one metric per variant, which is the line's DEFAULT; the
// PO line picks between the pair's listed metrics.
describe('Outbound PO lines — unit metric selection', () => {
  const disposableCategories = [];

  const createOutboundProduct = (payload) =>
    request(app).post('/api/configurations/outbound-products').set('Authorization', `Bearer ${token}`).send(payload);
  const createPackagingProduct = (payload) =>
    request(app).post('/api/packaging-raw-materials').set('Authorization', `Bearer ${token}`).send(payload);
  const getPO = (id) =>
    request(app).get(`/api/outbound-pos/${id}`).set('Authorization', `Bearer ${token}`);

  // An article listed under two metrics, under a category unique to this test so
  // cleanup can never touch the migration-seeded taxonomy the other outbound test
  // files share -- same disposable-catalog convention as
  // packagingRawMaterials.test.js. defaultMetric is what the packaging catalog
  // records, i.e. what a line falls back to when the payload names none.
  async function twoMetricArticle({ defaultMetric = 'Taga' } = {}) {
    const category = `Cat ${uid()}`;
    const item_name = `Item ${uid()}`;
    disposableCategories.push(category);
    await createOutboundProduct({ category, item_name, unit_metric: 'Taga' });
    await createOutboundProduct({ category, item_name, unit_metric: 'mtrs' });
    const variant = '75" Dark Color';
    await createPackagingProduct({ category, item_name, variant, unit_metric: defaultMetric });
    return { category, item_name, variant };
  }

  // A PO whose single line is this article, left approved so it can be PATCHed.
  async function poForArticle(article, lineOverrides = {}) {
    const vendor = await createVendor([article]);
    const po = await createPO({
      vendor_id: vendor.body.id,
      approved_by: adminUserId,
      approval_date: '2026-01-01',
      lines: [lineFor(article, lineOverrides)],
    });
    expect(po.status).toBe(201);
    const [lineId] = await lineIdsOf(po.body.id);
    return { vendor: vendor.body, poId: po.body.id, lineId };
  }

  afterAll(async () => {
    for (const category of disposableCategories) {
      await db.execute({ sql: 'DELETE FROM packaging_raw_materials WHERE category = ?', args: [category] });
      await db.execute({ sql: 'DELETE FROM outbound_products WHERE category = ?', args: [category] });
    }
  });

  describe('the options a mapping publishes', () => {
    test('a vendor article carries every metric its pair is listed under, plus the catalog default', async () => {
      const article = await twoMetricArticle();
      const vendor = await createVendor([article]);
      const res = await request(app).get('/api/outbound-vendors').set('Authorization', `Bearer ${token}`);

      const mapped = res.body
        .find(v => v.id === vendor.body.id).articles
        .find(a => a.category === article.category);
      expect(mapped.unit_metric).toBe('Taga');
      expect([...mapped.unit_metrics].sort()).toEqual(['Taga', 'mtrs'].sort());
    });

    test('a single-metric article publishes a one-element list', async () => {
      const vendor = await createVendor(); // Raw Material / Caps, seeded as pcs
      const res = await request(app).get('/api/outbound-vendors').set('Authorization', `Bearer ${token}`);
      const mapped = res.body.find(v => v.id === vendor.body.id).articles[0];
      expect(mapped.unit_metrics).toEqual([mapped.unit_metric]);
    });
  });

  describe('POST /api/outbound-pos — create', () => {
    test('stores the metric the payload picked', async () => {
      const article = await twoMetricArticle();
      const { poId } = await poForArticle(article, { unit_metric: 'mtrs' });
      const po = await getPO(poId);
      expect(po.body.lines[0].unit_metric).toBe('mtrs');
    });

    test("stores it in the master's casing, not the payload's", async () => {
      const article = await twoMetricArticle();
      const { poId } = await poForArticle(article, { unit_metric: 'MTRS' });
      const po = await getPO(poId);
      expect(po.body.lines[0].unit_metric).toBe('mtrs');
    });

    test('rejects a metric the pair is not listed under, naming the ones it is', async () => {
      const article = await twoMetricArticle();
      const vendor = await createVendor([article]);
      const res = await createPO({
        vendor_id: vendor.body.id,
        lines: [lineFor(article), lineFor(article, { unit_metric: 'furlongs' })],
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('Line 2');
      expect(res.body.message).toContain('furlongs');
      expect(res.body.message).toContain('Taga');
      expect(res.body.message).toContain('mtrs');
    });

    test('omitting unit_metric still falls back to the catalog default', async () => {
      // Regression guard: the field stays optional, so every caller that
      // predates it — and the client, before an article is picked — keeps the
      // exact behaviour it had when the server derived the metric alone.
      const article = await twoMetricArticle({ defaultMetric: 'mtrs' });
      const { poId } = await poForArticle(article);
      const po = await getPO(poId);
      expect(po.body.lines[0].unit_metric).toBe('mtrs');
    });
  });

  describe('PATCH /api/outbound-pos/:id — update', () => {
    test('the metric can be changed while the line is still Open, and the change is audited', async () => {
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { unit_metric: 'Taga' });

      const res = await patchPO(poId, {
        lines: [{ id: lineId, line_no: 1, ...lineFor(article, { unit_metric: 'mtrs' }) }],
      });
      expect(res.status).toBe(200);
      expect(res.body.lines[0].unit_metric).toBe('mtrs');

      const audit = await auditFor('outbound_po_line', lineId);
      const entry = audit.body.find(e => e.action_type === 'OUTBOUND_PO_LINE_UPDATE');
      expect(entry).toBeTruthy();
      expect(entry.changes.some(c => c.field === 'unit_metric' && c.new === 'mtrs')).toBe(true);
    });

    test('the metric is locked once the line has been received against', async () => {
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { qty: 5, unit_metric: 'Taga' });
      const receipt = await postReceipt(poId, lineId, { received_qty: 2 });
      expect(receipt.status).toBe(201);

      const res = await patchPO(poId, {
        lines: [{ id: lineId, line_no: 1, ...lineFor(article, { qty: 5, unit_metric: 'mtrs' }) }],
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/unit metric cannot be changed/);

      const po = await getPO(poId);
      expect(po.body.lines[0].unit_metric).toBe('Taga');
    });

    test('a received line still accepts unrelated edits, as long as its metric is unchanged', async () => {
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { qty: 5, unit_metric: 'Taga' });
      expect((await postReceipt(poId, lineId, { received_qty: 2 })).status).toBe(201);

      const res = await patchPO(poId, {
        lines: [{ id: lineId, line_no: 1, ...lineFor(article, { qty: 9, unit_metric: 'Taga' }) }],
      });
      expect(res.status).toBe(200);
      expect(res.body.lines[0]).toMatchObject({ qty: 9, unit_metric: 'Taga' });
    });

    test('a line keeps re-saving after its metric is retired from the master', async () => {
      // Grandfathering: a taxonomy edit must never leave an existing PO stuck,
      // the same guarantee validateLines gives article tuples.
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { unit_metric: 'mtrs' });
      await db.execute({
        sql: 'DELETE FROM outbound_products WHERE category = ? AND unit_metric = ?',
        args: [article.category, 'mtrs'],
      });

      const res = await patchPO(poId, {
        lines: [{ id: lineId, line_no: 1, ...lineFor(article, { qty: 4, unit_metric: 'mtrs' }) }],
      });
      expect(res.status).toBe(200);
      expect(res.body.lines[0]).toMatchObject({ qty: 4, unit_metric: 'mtrs' });
    });
  });

  // Migration 084 stored the unit a receipt was counted in, and let it be any
  // unit the article was listed under. It is now the line's and nothing else:
  // a delivery counted in another unit changes what its quantity means, and
  // with the UM deciding metres or dozens, which figures the receipt asks for.
  describe('the unit a RECEIPT was counted in', () => {
    const receiptOf = async (poId, lineId) => {
      const po = await getPO(poId);
      const line = po.body.lines.find(l => l.id === lineId);
      return line.receipts[line.receipts.length - 1];
    };
    const patchReceipt = (poId, lineId, receiptId, body) => request(app)
      .patch(`/api/outbound-pos/${poId}/lines/${lineId}/receipts/${receiptId}`)
      .set('Authorization', `Bearer ${token}`)
      .send(withParty(body));

    test('defaults to the unit the line was written in', async () => {
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { qty: 5, unit_metric: 'mtrs' });
      expect((await postReceipt(poId, lineId, { received_qty: 2 })).status).toBe(201);
      expect((await receiptOf(poId, lineId)).unit_metric).toBe('mtrs');
    });

    test("the line's own unit in another casing is accepted, and stored as the line has it", async () => {
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { qty: 5, unit_metric: 'mtrs' });
      expect((await postReceipt(poId, lineId, { received_qty: 2, unit_metric: 'MTRS' })).status).toBe(201);
      expect((await receiptOf(poId, lineId)).unit_metric).toBe('mtrs');
    });

    test('any other unit is refused, even one the article is listed under', async () => {
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { qty: 5, unit_metric: 'Taga' });
      const listed = await postReceipt(poId, lineId, { received_qty: 2, unit_metric: 'mtrs' });
      expect(listed.status).toBe(400);
      expect(listed.body.message).toBe('A receipt is counted in the unit the line was ordered in (Taga)');
      const unlisted = await postReceipt(poId, lineId, { received_qty: 2, unit_metric: 'furlongs' });
      expect(unlisted.status).toBe(400);
      expect(unlisted.body.message).toBe('A receipt is counted in the unit the line was ordered in (Taga)');
    });

    // The rule sits AFTER the existing ones, because the first error a body with
    // several omissions returns is the contract the client mirrors. A wrong unit
    // must not mask a missing Bill No.
    test('is reported after the older required fields', async () => {
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { qty: 5, unit_metric: 'Taga' });
      const res = await request(app)
        .post(`/api/outbound-pos/${poId}/lines/${lineId}/receipts`)
        .set('Authorization', `Bearer ${token}`)
        .send({ received_qty: 2, received_rate: 10, checked_by: warehousePocId, warehouse_id: panchalId, unit_metric: 'mtrs' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Bill No is required/);
    });

    test('with no arrival unit, an edit cannot change it, and one that leaves it alone still saves', async () => {
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { qty: 5, unit_metric: 'Taga' });
      const created = await postReceipt(poId, lineId, { received_qty: 2 });
      expect((await receiptOf(poId, lineId)).unit_metric).toBe('Taga');

      const moved = await patchReceipt(poId, lineId, created.body.id, { unit_metric: 'mtrs' });
      expect(moved.status).toBe(400);
      expect(moved.body.message).toBe('A receipt is counted in the unit the line was ordered in (Taga)');

      const kept = await patchReceipt(poId, lineId, created.body.id, { unit_metric: 'taga', received_qty: 3 });
      expect(kept.status).toBe(200);
      expect(await receiptOf(poId, lineId)).toMatchObject({ unit_metric: 'Taga', received_qty: 3 });
    });

    // A taxonomy edit must never leave an existing receipt unsaveable.
    test("a receipt stays editable after its line's unit is retired from the master", async () => {
      const article = await twoMetricArticle();
      const { poId, lineId } = await poForArticle(article, { qty: 5, unit_metric: 'mtrs' });
      const created = await postReceipt(poId, lineId, { received_qty: 2, unit_metric: 'mtrs' });
      expect(created.status).toBe(201);
      await db.execute({
        sql: 'DELETE FROM outbound_products WHERE category = ? AND unit_metric = ?',
        args: [article.category, 'mtrs'],
      });

      const res = await patchReceipt(poId, lineId, created.body.id, { unit_metric: 'mtrs', received_qty: 3 });
      expect(res.status).toBe(200);
      expect((await receiptOf(poId, lineId)).unit_metric).toBe('mtrs');
    });

    // Migration 112: an article that ARRIVES in another unit from the one it is
    // ordered in (the Outbound Product List's "Receive in") -- Socks in pcs
    // against doz, fabric in mtr against Taga. received_qty stays in the
    // receipt's own unit, and the line counts line_qty, in its own.
    describe('in the unit the goods arrive in', () => {
      async function arrivalArticle({ ordered = 'doz', arrives = 'pcs', stitching = false } = {}) {
        const category = `Cat ${uid()}`;
        const item_name = `Item ${uid()}`;
        disposableCategories.push(category);
        const op = await createOutboundProduct({
          category, item_name, unit_metric: ordered, receive_unit_metric: arrives, goes_to_stitching: stitching,
        });
        expect(op.status).toBe(201);
        await createPackagingProduct({ category, item_name, variant: 'V1', unit_metric: ordered });
        return { category, item_name, variant: 'V1', productId: op.body.id };
      }
      const lineOf = async (poId, lineId) => (await getPO(poId)).body.lines.find(l => l.id === lineId);

      test('the line carries its arrival unit, and the line unit stays the default', async () => {
        const article = await arrivalArticle();
        const { poId, lineId } = await poForArticle(article, { qty: 300, unit_metric: 'doz' });
        expect((await lineOf(poId, lineId)).receive_unit_metric).toBe('pcs');
        // An API caller naming no unit gets the line's, as before.
        expect((await postReceipt(poId, lineId, { received_qty: 10 })).status).toBe(201);
        expect(await receiptOf(poId, lineId)).toMatchObject({ unit_metric: 'doz', received_qty: 10, line_qty: null });
        expect((await lineOf(poId, lineId)).received).toBe(10);
      });

      test('pieces against dozens: the line counts the dozens they make', async () => {
        const article = await arrivalArticle();
        const { poId, lineId } = await poForArticle(article, { qty: 300, unit_metric: 'doz' });
        const res = await postReceipt(poId, lineId, { received_qty: 3600, unit_metric: 'PCS', received_rate: 30.75 });
        expect(res.status).toBe(201);
        expect(await receiptOf(poId, lineId)).toMatchObject({ unit_metric: 'pcs', received_qty: 3600, line_qty: 300 });
        const line = await lineOf(poId, lineId);
        expect(line.received).toBe(300);
        // Fully received: the line takes no more.
        const more = await postReceipt(poId, lineId, { received_qty: 12, unit_metric: 'pcs' });
        expect(more.status).toBe(400);
        expect(more.body.message).toMatch(/already Closed/);
        // A line_qty sent for a unit that converts is ignored.
        const { poId: p2, lineId: l2 } = await poForArticle(article, { qty: 300, unit_metric: 'doz' });
        await postReceipt(p2, l2, { received_qty: 1200, unit_metric: 'pcs', line_qty: 999 });
        expect((await receiptOf(p2, l2)).line_qty).toBe(100);
      });

      test('the Qty difference and a write-off are in the line\'s unit', async () => {
        const article = await arrivalArticle();
        const { poId, lineId } = await poForArticle(article, { qty: 300, unit_metric: 'doz' });
        // 3000 pcs is 250 doz: 50 doz short, never 3000 - 300 over.
        const over = await postReceipt(poId, lineId, {
          received_qty: 3000, unit_metric: 'pcs', qty_diff_action: 'rollover', qty_diff_reason: 'x',
        });
        expect(over.status).toBe(400);
        expect(over.body.message).toBe('Nothing to roll over - this delivery is not over');
        const short = await postReceipt(poId, lineId, {
          received_qty: 3000, unit_metric: 'pcs', qty_diff_action: 'write_off', qty_diff_reason: 'mill closed',
        });
        expect(short.status).toBe(201);
        const line = await lineOf(poId, lineId);
        expect(line.received).toBe(250);
        expect(line.short).toBe(50);
      });

      test('any other unit is refused, naming both', async () => {
        const article = await arrivalArticle();
        const { poId, lineId } = await poForArticle(article, { qty: 300, unit_metric: 'doz' });
        const res = await postReceipt(poId, lineId, { received_qty: 2, unit_metric: 'kg' });
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('A receipt is counted in pcs or in the unit the line was ordered in (doz)');
      });

      test('metres against Taga: the Taga it counts is typed, and Received Qty is the metres', async () => {
        const article = await arrivalArticle({ ordered: 'Taga', arrives: 'mtr', stitching: true });
        const { poId, lineId } = await poForArticle(article, { qty: 348, unit_metric: 'Taga' });
        const base = { incoming_stage: 'Processing', incoming_no: '77', received_qty: 3075, unit_metric: 'mtr' };

        const missing = await postReceipt(poId, lineId, base);
        expect(missing.status).toBe(400);
        expect(missing.body.message).toBe('Qty in Taga is required');
        // Next to Received Qty, so ahead of the Bill No -- as on the form.
        const both = await postReceipt(poId, lineId, { ...base, bill_no: '' });
        expect(both.body.message).toBe('Qty in Taga is required');

        const ok = await postReceipt(poId, lineId, { ...base, line_qty: 36 });
        expect(ok.status).toBe(201);
        expect(await receiptOf(poId, lineId)).toMatchObject({
          unit_metric: 'mtr', received_qty: 3075, line_qty: 36, qty_in_metres: 3075,
        });
        expect((await lineOf(poId, lineId)).received).toBe(36);
      });

      test('an edit can move between the two units, and line_qty follows', async () => {
        const article = await arrivalArticle();
        const { poId, lineId } = await poForArticle(article, { qty: 300, unit_metric: 'doz' });
        const created = await postReceipt(poId, lineId, { received_qty: 1200, unit_metric: 'pcs' });
        expect((await lineOf(poId, lineId)).received).toBe(100);

        const toDoz = await patchReceipt(poId, lineId, created.body.id, { unit_metric: 'doz', received_qty: 250 });
        expect(toDoz.status).toBe(200);
        expect(await receiptOf(poId, lineId)).toMatchObject({ unit_metric: 'doz', received_qty: 250, line_qty: null });
        expect((await lineOf(poId, lineId)).received).toBe(250);

        const back = await patchReceipt(poId, lineId, created.body.id, { unit_metric: 'pcs', received_qty: 600 });
        expect(back.status).toBe(200);
        expect((await receiptOf(poId, lineId)).line_qty).toBe(50);
        expect((await lineOf(poId, lineId)).received).toBe(50);
      });

      test('an edit moving into a unit that does not convert asks for the figure', async () => {
        const article = await arrivalArticle({ ordered: 'Taga', arrives: 'mtr', stitching: true });
        const { poId, lineId } = await poForArticle(article, { qty: 348, unit_metric: 'Taga' });
        const created = await postReceipt(poId, lineId, {
          incoming_stage: 'Processing', incoming_no: '78', received_qty: 36, qty_in_metres: 3100,
        });
        expect(created.status).toBe(201);
        const bare = await patchReceipt(poId, lineId, created.body.id, { unit_metric: 'mtr', received_qty: 3100 });
        expect(bare.status).toBe(400);
        expect(bare.body.message).toBe('Qty in Taga is required');
        const ok = await patchReceipt(poId, lineId, created.body.id, { unit_metric: 'mtr', received_qty: 3100, line_qty: 36 });
        expect(ok.status).toBe(200);
        expect(await receiptOf(poId, lineId)).toMatchObject({ unit_metric: 'mtr', line_qty: 36, qty_in_metres: 3100 });
        // Once stored, an unrelated edit does not ask again.
        expect((await patchReceipt(poId, lineId, created.body.id, { note: 'damp' })).status).toBe(200);
      });

      // Clearing Receive in on the master never strands a receipt taken in it.
      test('a receipt stays editable in its unit after the master stops offering it', async () => {
        const article = await arrivalArticle();
        const { poId, lineId } = await poForArticle(article, { qty: 300, unit_metric: 'doz' });
        const created = await postReceipt(poId, lineId, { received_qty: 1200, unit_metric: 'pcs' });
        const cleared = await request(app)
          .patch(`/api/configurations/outbound-products/${article.productId}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ receive_unit_metric: '' });
        expect(cleared.status).toBe(200);
        expect(cleared.body.receive_unit_metric).toBeNull();

        const res = await patchReceipt(poId, lineId, created.body.id, { unit_metric: 'pcs', received_qty: 2400 });
        expect(res.status).toBe(200);
        expect(await receiptOf(poId, lineId)).toMatchObject({ unit_metric: 'pcs', received_qty: 2400, line_qty: 200 });
      });
    });
  });
});
