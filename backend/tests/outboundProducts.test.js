const request = require('supertest');
const app = require('../app');
const { db } = require('./helpers/db');
const { stageHolder } = require('./helpers/stageParty');

let token;
let uidCounter = 0;
const uid = () => `${Date.now()}-${uidCounter++}`;
// A unique Incoming No: the gate register's number is digits only (2026-12-19).
const gateNo = () => `${Date.now()}${uidCounter++}`;

const authed = (req) => req.set('Authorization', `Bearer ${token}`);

function createProduct(overrides = {}) {
  return authed(request(app).post('/api/configurations/outbound-products')).send({
    category: `Cat ${uid()}`,
    item_name: `Item ${uid()}`,
    unit_metric: 'pcs',
    ...overrides,
  });
}

function createPackagingProduct(payload) {
  return authed(request(app).post('/api/packaging-raw-materials')).send(payload);
}

// Rows created here are keyed on a per-test uid, so tests do not collide and
// the migration-seeded taxonomy (Raw Material / Caps, Packaging / Corrugated…)
// stays intact for the other outbound test files.
async function cleanup(category) {
  await db.execute({ sql: 'DELETE FROM packaging_raw_materials WHERE category = ?', args: [category] });
  await db.execute({ sql: 'DELETE FROM outbound_products WHERE category = ?', args: [category] });
}

beforeAll(async () => {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ username: 'admin', password: 'RoyalMart#Admin24' });
  token = res.body.accessToken;
});

describe('Outbound Product List API', () => {
  describe('CRUD', () => {
    test('creates an entry and returns it with a zero usage count', async () => {
      const res = await createProduct({ unit_metric: 'roll' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ unit_metric: 'roll', is_active: 1, products_using: 0 });
      await cleanup(res.body.category);
    });

    test.each(['category', 'item_name', 'unit_metric'])('rejects a missing %s', async (field) => {
      const res = await createProduct({ [field]: '   ' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(new RegExp(`${field} is required`));
    });

    test('rejects a duplicate category + item name + unit metric, case-insensitively', async () => {
      const category = `Cat ${uid()}`;
      const itemName = `Item ${uid()}`;
      const first = await createProduct({ category, item_name: itemName, unit_metric: 'pcs' });
      expect(first.status).toBe(201);

      const second = await createProduct({
        category: category.toUpperCase(),
        item_name: itemName.toUpperCase(),
        unit_metric: 'PCS',
      });
      expect(second.status).toBe(409);
      expect(second.body.message).toMatch(/already in the Outbound Product List/);
      await cleanup(category);
    });

    // The reason unit metric joined the key in migration 064.
    test('accepts the same category + item name under a different unit metric', async () => {
      const category = `Cat ${uid()}`;
      const itemName = `Item ${uid()}`;
      const pcs = await createProduct({ category, item_name: itemName, unit_metric: 'pcs' });
      expect(pcs.status).toBe(201);

      const mtr = await createProduct({ category, item_name: itemName, unit_metric: 'mtr' });
      expect(mtr.status).toBe(201);
      expect(mtr.body.id).not.toBe(pcs.body.id);
      await cleanup(category);
    });

    test('lists active entries first, with usage counts', async () => {
      const active = await createProduct();
      const inactive = await createProduct();
      await authed(request(app).delete(`/api/configurations/outbound-products/${inactive.body.id}`));

      await createPackagingProduct({
        category: active.body.category, item_name: active.body.item_name, variant: '5 Ply',
      });

      const res = await authed(request(app).get('/api/configurations/outbound-products'));
      expect(res.status).toBe(200);
      const activeIdx = res.body.findIndex(r => r.id === active.body.id);
      const inactiveIdx = res.body.findIndex(r => r.id === inactive.body.id);
      expect(activeIdx).toBeGreaterThanOrEqual(0);
      expect(activeIdx).toBeLessThan(inactiveIdx);
      expect(res.body[activeIdx].products_using).toBe(1);
      expect(res.body[inactiveIdx]).toMatchObject({ is_active: 0, products_using: 0 });

      await cleanup(active.body.category);
      await cleanup(inactive.body.category);
    });

    test('deactivate is a soft delete and is reversible', async () => {
      const created = await createProduct();
      const del = await authed(request(app).delete(`/api/configurations/outbound-products/${created.body.id}`));
      expect(del.status).toBe(200);
      expect(del.body.is_active).toBe(0);

      const back = await authed(request(app).patch(`/api/configurations/outbound-products/${created.body.id}`))
        .send({ is_active: true });
      expect(back.status).toBe(200);
      expect(back.body.is_active).toBe(1);
      await cleanup(created.body.category);
    });
  });

  describe('PATCH — rename cascade and unit metric cascade', () => {
    test('allows a rename while nothing uses the entry', async () => {
      const created = await createProduct();
      const renamed = `Item ${uid()}`;
      const res = await authed(request(app).patch(`/api/configurations/outbound-products/${created.body.id}`))
        .send({ item_name: renamed });
      expect(res.status).toBe(200);
      expect(res.body.item_name).toBe(renamed);
      await cleanup(created.body.category);
    });

    test('a rename cascades into packaging products and their vendor mappings', async () => {
      const created = await createProduct();
      const pkg = await createPackagingProduct({
        category: created.body.category, item_name: created.body.item_name, variant: '',
      });
      const { rows: vendorRows } = await db.execute({
        sql: 'INSERT INTO outbound_vendors (name) VALUES (?) RETURNING id',
        args: [`Rename Cascade Vendor ${uid()}`],
      });
      await db.execute({
        sql: `INSERT INTO outbound_vendor_articles (vendor_id, category, item_name, variant)
              VALUES (?, ?, ?, '')`,
        args: [vendorRows[0].id, created.body.category, created.body.item_name],
      });

      const renamedItem = `Item ${uid()}`;
      const res = await authed(request(app).patch(`/api/configurations/outbound-products/${created.body.id}`))
        .send({ item_name: renamedItem });
      expect(res.status).toBe(200);
      expect(res.body.item_name).toBe(renamedItem);

      const { rows: pkgRows } = await db.execute({
        sql: 'SELECT category, item_name FROM packaging_raw_materials WHERE id = ?',
        args: [pkg.body.id],
      });
      expect(pkgRows[0]).toMatchObject({ category: created.body.category, item_name: renamedItem });

      const { rows: articleRows } = await db.execute({
        sql: 'SELECT category, item_name FROM outbound_vendor_articles WHERE vendor_id = ?',
        args: [vendorRows[0].id],
      });
      expect(articleRows[0]).toMatchObject({ category: created.body.category, item_name: renamedItem });

      await db.execute({ sql: 'DELETE FROM outbound_vendor_articles WHERE vendor_id = ?', args: [vendorRows[0].id] });
      await db.execute({ sql: 'DELETE FROM outbound_vendors WHERE id = ?', args: [vendorRows[0].id] });
      await cleanup(created.body.category);
    });

    test('a casing-only correction is not treated as a rename', async () => {
      const created = await createProduct({ item_name: `item ${uid()}` });
      await createPackagingProduct({
        category: created.body.category, item_name: created.body.item_name, variant: '',
      });

      const res = await authed(request(app).patch(`/api/configurations/outbound-products/${created.body.id}`))
        .send({ item_name: created.body.item_name.toUpperCase() });
      expect(res.status).toBe(200);
      await cleanup(created.body.category);
    });

    test('a unit metric change cascades into the packaging products using it', async () => {
      const created = await createProduct({ unit_metric: 'pcs' });
      const pkg = await createPackagingProduct({
        category: created.body.category, item_name: created.body.item_name, variant: '5 Ply',
      });
      expect(pkg.body.unit_metric).toBe('pcs');

      const res = await authed(request(app).patch(`/api/configurations/outbound-products/${created.body.id}`))
        .send({ unit_metric: 'kg' });
      expect(res.status).toBe(200);

      const { rows } = await db.execute({
        sql: 'SELECT unit_metric FROM packaging_raw_materials WHERE id = ?',
        args: [pkg.body.id],
      });
      expect(rows[0].unit_metric).toBe('kg');
      await cleanup(created.body.category);
    });

    test('a unit metric change leaves outbound PO lines untouched', async () => {
      const created = await createProduct({ unit_metric: 'pcs' });
      await createPackagingProduct({
        category: created.body.category, item_name: created.body.item_name, variant: '',
      });

      // Historical PO lines snapshot their unit metric (migration 057), so the
      // cascade must not rewrite them. The vendor and PO are created here rather
      // than reused, since the other outbound test files reset those tables.
      const { rows: vendorRows } = await db.execute({
        sql: 'INSERT INTO outbound_vendors (name) VALUES (?) RETURNING id',
        args: [`UM Cascade Vendor ${uid()}`],
      });
      const { rows: poRows } = await db.execute({
        sql: `INSERT INTO outbound_pos (vendor_id, status, created_by)
              VALUES (?, 'Open', (SELECT id FROM users ORDER BY id LIMIT 1)) RETURNING id`,
        args: [vendorRows[0].id],
      });
      const { rows: lineRows } = await db.execute({
        sql: `INSERT INTO outbound_po_lines (po_id, line_no, category, item_name, variant, qty, rate, unit_metric)
              VALUES (?, 1, ?, ?, '', 10, 5, 'pcs') RETURNING id`,
        args: [poRows[0].id, created.body.category, created.body.item_name],
      });

      const patched = await authed(request(app).patch(`/api/configurations/outbound-products/${created.body.id}`))
        .send({ unit_metric: 'kg' });
      expect(patched.status).toBe(200);

      const { rows } = await db.execute({
        sql: 'SELECT unit_metric FROM outbound_po_lines WHERE id = ?',
        args: [lineRows[0].id],
      });
      expect(rows[0].unit_metric).toBe('pcs');

      await db.execute({ sql: 'DELETE FROM outbound_po_lines WHERE po_id = ?', args: [poRows[0].id] });
      await db.execute({ sql: 'DELETE FROM outbound_pos WHERE id = ?', args: [poRows[0].id] });
      await db.execute({ sql: 'DELETE FROM outbound_vendors WHERE id = ?', args: [vendorRows[0].id] });
      await cleanup(created.body.category);
    });
  });
});

describe('Packaging products validate against the Outbound Product List', () => {
  test('rejects a category + item name that is not listed', async () => {
    const res = await createPackagingProduct({
      category: `Bogus ${uid()}`, item_name: 'Nothing', variant: '', unit_metric: 'pcs',
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/not in the Outbound Product List/);
  });

  test('rejects a listed item under the wrong category', async () => {
    const res = await createPackagingProduct({
      category: 'Packaging', item_name: 'Caps', variant: '', unit_metric: 'pcs',
    });
    expect(res.status).toBe(400);
  });

  test('rejects an entry that has been deactivated', async () => {
    const created = await createProduct();
    await authed(request(app).delete(`/api/configurations/outbound-products/${created.body.id}`));
    const res = await createPackagingProduct({
      category: created.body.category, item_name: created.body.item_name, variant: '',
    });
    expect(res.status).toBe(400);
    await cleanup(created.body.category);
  });

  test('canonicalises casing and takes the unit metric from the master, ignoring the one sent', async () => {
    const created = await createProduct({ unit_metric: 'meter' });
    const res = await createPackagingProduct({
      category: created.body.category.toUpperCase(),
      item_name: created.body.item_name.toUpperCase(),
      variant: '80',
      unit_metric: 'tonne',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      category: created.body.category,
      item_name: created.body.item_name,
      unit_metric: 'meter',
    });
    await cleanup(created.body.category);
  });

  test('update is validated too', async () => {
    const created = await createProduct();
    const pkg = await createPackagingProduct({
      category: created.body.category, item_name: created.body.item_name, variant: '',
    });
    const res = await authed(request(app).put(`/api/packaging-raw-materials/${pkg.body.id}`))
      .send({ category: `Bogus ${uid()}`, item_name: 'Nothing' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/not in the Outbound Product List/);
    await cleanup(created.body.category);
  });

  test('bulk upload skips unlisted rows and derives the unit metric for the rest', async () => {
    const created = await createProduct({ unit_metric: 'roll' });
    const bogus = `Bogus ${uid()}`;
    const res = await authed(request(app).post('/api/packaging-raw-materials/bulk')).send({
      rows: [
        { category: created.body.category, item_name: created.body.item_name, variant: '60', unit_metric: 'ignored' },
        { category: bogus, item_name: 'Nothing', variant: '', unit_metric: 'pcs' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(1);
    expect(res.body.skipped).toHaveLength(1);
    expect(res.body.skipped[0]).toMatchObject({ row: 3 });
    expect(res.body.skipped[0].reason).toMatch(/not in the Outbound Product List/);

    const { rows } = await db.execute({
      sql: 'SELECT unit_metric FROM packaging_raw_materials WHERE category = ? AND variant = ?',
      args: [created.body.category, '60'],
    });
    expect(rows[0].unit_metric).toBe('roll');
    await cleanup(created.body.category);
  });
});

// The "Goes through Stitching" tick. It decides THAT an article travels the
// Stitching page; its unit metric decides how (dozens or pieces skip
// Processing). Unticking is refused while the article has lots there.
describe('Goes through Stitching', () => {
  test('creates ticked or not', async () => {
    const ticked = await createProduct({ goes_to_stitching: true });
    expect(ticked.status).toBe(201);
    expect(ticked.body.goes_to_stitching).toBe(1);
    await cleanup(ticked.body.category);

    const plain = await createProduct();
    expect(plain.body.goes_to_stitching).toBe(0);
    await cleanup(plain.body.category);
  });

  // A browser still holding the 091 form sends stitching_type instead. The
  // column went in 093, but the field is still read as the tick.
  test('a stale stitching_type still reads as the tick', async () => {
    const res = await createProduct({ stitching_type: 'Readymade' });
    expect(res.body.goes_to_stitching).toBe(1);
    const cleared = await authed(request(app).patch(`/api/configurations/outbound-products/${res.body.id}`))
      .send({ stitching_type: '' });
    expect(cleared.body.goes_to_stitching).toBe(0);
    await cleanup(res.body.category);
  });

  // A lot on the Stitching page: a fresh ticked article bought in dozens,
  // received straight in at Stitching.
  async function articleWithLot() {
    const created = await createProduct({ unit_metric: 'dz', goes_to_stitching: true });
    const { category, item_name } = created.body;
    await createPackagingProduct({ category, item_name, unit_metric: 'dz' });
    const vendor = await authed(request(app).post('/api/outbound-vendors'))
      .send({ name: `Tick Vendor ${uid()}`, articles: [{ category, item_name }] });
    const po = await authed(request(app).post('/api/outbound-pos')).send({
      vendor_id: vendor.body.id,
      lines: [{ category, item_name, qty: 100, rate: 10 }],
    });
    const detail = await authed(request(app).get(`/api/outbound-pos/${po.body.id}`));
    const lineId = detail.body.lines[0].id;
    const receipt = await authed(request(app).post(`/api/outbound-pos/${po.body.id}/lines/${lineId}/receipts`)).send({
      received_qty: 10, received_rate: 10, bill_no: `B-${uid()}`,
      incoming_no: gateNo(), incoming_stage: 'Stitching', stage_party_name: (await stageHolder()).name,
    });
    expect(receipt.status).toBe(201);
    return { product: created.body, poId: po.body.id, lineId, receiptId: receipt.body.id };
  }

  const stitchingLot = async (receiptId) => {
    const res = await authed(request(app).get('/api/stitching')).query({ stage: 'Stitching', page_size: 'all' });
    expect(res.status).toBe(200);
    return res.body.rows.find(r => r.src === 'receipt' && r.id === receiptId);
  };

  // 2026-12-27: Handkerchief in doz was never meant to go through Stitching.
  // The tick is about the article's NEXT receipts -- what is already a lot
  // stays one, closed history included, and only later receipts skip the page.
  test('unticking leaves the lots on Stitching, and only new receipts skip it', async () => {
    const { product, poId, lineId, receiptId } = await articleWithLot();
    const patch = (body) => authed(request(app).patch(`/api/configurations/outbound-products/${product.id}`)).send(body);
    const receiptUrl = `/api/outbound-pos/${poId}/lines/${lineId}/receipts`;

    const untick = await patch({ goes_to_stitching: false });
    expect(untick.status).toBe(200);
    expect(untick.body.goes_to_stitching).toBe(0);

    // The lot is still on the Stitching page.
    expect(await stitchingLot(receiptId)).toMatchObject({ stage: 'Stitching', received_dozens: 10 });

    // Editing it is still editing a lot: it keeps its stage -- not the
    // warehouse form a packaging receipt would demand.
    const edited = await authed(request(app).patch(`${receiptUrl}/${receiptId}`)).send({ bill_no: `B-${uid()}` });
    expect(edited.status).toBe(200);
    expect(await stitchingLot(receiptId)).toMatchObject({ stage: 'Stitching' });

    // The next receipt is booked into a warehouse, like packaging, and is no lot.
    const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
    const adminId = login.body.user.id;
    await db.execute({ sql: "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'Warehouse_POC')", args: [adminId] });
    const panchalId = Number((await db.execute("SELECT id FROM warehouses WHERE name = 'Panchal'")).rows[0].id);
    const stageless = await authed(request(app).post(receiptUrl)).send({
      received_qty: 5, received_rate: 10, bill_no: `B-${uid()}`, incoming_no: gateNo(),
    });
    expect(stageless.status).toBe(400);
    expect(stageless.body.message).toBe('Warehouse is required');
    const next = await authed(request(app).post(receiptUrl)).send({
      received_qty: 5, received_rate: 10, bill_no: `B-${uid()}`, incoming_no: gateNo(),
      warehouse_id: panchalId, checked_by: adminId,
    });
    expect(next.status).toBe(201);
    expect(await stitchingLot(next.body.id)).toBeUndefined();

    // Neither is flagged for a missing warehouse: the lot's stage says where it
    // is. Per receipt is the JS half of the flag, the line's roll-up the SQL one.
    const detail = await authed(request(app).get(`/api/outbound-pos/${poId}`));
    expect(detail.body.lines[0].flags).not.toContain('missing_warehouse');
    const receipts = detail.body.lines[0].receipts;
    expect(receipts.find(r => r.id === receiptId).flags).not.toContain('missing_warehouse');
    expect(receipts.find(r => r.id === next.body.id).flags).not.toContain('missing_warehouse');

    // Ticking it again is allowed too.
    expect((await patch({ goes_to_stitching: true })).status).toBe(200);
  });

  test('ticking is always allowed', async () => {
    const created = await createProduct({ unit_metric: 'pcs' });
    const res = await authed(request(app).patch(`/api/configurations/outbound-products/${created.body.id}`))
      .send({ goes_to_stitching: true });
    expect(res.status).toBe(200);
    expect(res.body.goes_to_stitching).toBe(1);
    await cleanup(created.body.category);
  });
});

// Migration 112: the unit an article ARRIVES and is billed in, when it is not
// the unit it is ordered in -- Socks in pcs against doz, fabric in mtr against
// Taga. Receipts are offered it first (outboundPOs.test.js covers that side).
describe('Receive in', () => {
  const patch = (id, body) => authed(request(app).patch(`/api/configurations/outbound-products/${id}`)).send(body);

  test('is optional, and stored trimmed', async () => {
    const plain = await createProduct({ unit_metric: 'doz' });
    expect(plain.status).toBe(201);
    expect(plain.body.receive_unit_metric).toBeNull();
    const socks = await createProduct({ unit_metric: 'doz', receive_unit_metric: '  pcs ' });
    expect(socks.status).toBe(201);
    expect(socks.body.receive_unit_metric).toBe('pcs');
    const listed = await authed(request(app).get('/api/configurations/outbound-products'));
    expect(listed.body.find(r => r.id === socks.body.id).receive_unit_metric).toBe('pcs');
    await cleanup(plain.body.category);
    await cleanup(socks.body.category);
  });

  test('is never the unit metric itself, in any casing', async () => {
    const res = await createProduct({ unit_metric: 'Taga', receive_unit_metric: 'taga' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Receive in must be a different unit from the Unit Metric');
    const created = await createProduct({ unit_metric: 'Taga', receive_unit_metric: 'mtr' });
    // Moving the unit metric onto it is refused the same way.
    const clash = await patch(created.body.id, { unit_metric: 'MTR' });
    expect(clash.status).toBe(400);
    expect(clash.body.message).toBe('Receive in must be a different unit from the Unit Metric');
    await cleanup(created.body.category);
  });

  test('is set, changed and cleared on an edit, and audited', async () => {
    const created = await createProduct({ unit_metric: 'doz' });
    const set = await patch(created.body.id, { receive_unit_metric: 'pcs' });
    expect(set.status).toBe(200);
    expect(set.body.receive_unit_metric).toBe('pcs');
    // An edit that does not send it leaves it alone.
    const other = await patch(created.body.id, { goes_to_stitching: false });
    expect(other.body.receive_unit_metric).toBe('pcs');
    const cleared = await patch(created.body.id, { receive_unit_metric: '' });
    expect(cleared.body.receive_unit_metric).toBeNull();

    const { rows } = await db.execute({
      sql: `SELECT changes FROM audit_logs WHERE entity_type = 'outbound_product' AND entity_id = ?
             AND action_type = 'OUTBOUND_PRODUCT_UPDATE' ORDER BY id`,
      args: [String(created.body.id)],
    });
    const diffs = rows.map(r => JSON.stringify(r.changes || ''));
    expect(diffs.some(d => d.includes('receive_unit_metric'))).toBe(true);
    await cleanup(created.body.category);
  });

  // Seeded by 112 so the form offers the arrival unit from the first deploy.
  test('the fabric the migrations seed arrives in mtr', async () => {
    const { rows } = await db.execute(
      "SELECT receive_unit_metric FROM outbound_products WHERE item_name = 'Handkerchief - Bundle Fabric' AND unit_metric = 'Taga'",
    );
    expect(rows.map(r => r.receive_unit_metric)).toEqual(['mtr']);
  });
});
