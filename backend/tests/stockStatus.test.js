const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../app');
const { db } = require('./helpers/db');
const { differences } = require('../src/services/stockDaily.service');
const { openDemand } = require('../src/services/openDemand.service');
const { stageHolder } = require('./helpers/stageParty');
const {
  STOCK_STATUS, MIN_STOCK_MAX, MIN_STOCK_DECIMALS,
  stockStatusOf, minStockError, toPieces, rawLinkError,
} = require('../src/services/stockStatus.service');
const { rawProductKeys, suggestRawProduct } = require('../src/services/rawProductLinks.service');

// Stock against open POs (migration 114, client 2026-12-20): the Stock page's
// Need, After and Status, its In transit lists, and Stock Setup. The rules:
//   NEED -- shown live, to whoever sees Procurement Status. Stock is the last
//   finished count plus today's scans (2027-01-02; it was T-1 before). Demand is
//   OPEN marketplace POs only (not Closed, not Deleted), exploded through vendor
//   code -> SKU -> recipe. A raw product's stock is its linked articles', dozens
//   x 12 = pieces. After = stock - need. Short below 0, Below minimum under the
//   minimum, else OK -- no overstock. Until it is linked, a Raw Material article
//   (and a raw product nothing counts as) is Not linked, never a false Short.
//   STOCK SETUP (Admin -> Purchase Config, its own See / Edit) -- one table of
//   articles, one Save. LINKS: only a Raw Material article in dozens or pieces
//   counts as a raw product, one at most, and Packaging Items no longer sets
//   one. MINIMUMS: per article, in its own unit, audited -- a raw product's is
//   its linked articles', in pieces, added up. The page itself is read-only.
//   IN TRANSIT -- two tabs: lots Pending/Partial at Processing, Stitching or
//   Packing, and outbound PO lines not fully received.
// Messages are asserted verbatim where src/utils/stockStatus.js mirrors them.

let adminToken;
let stationToken;
let adminId;
let uidCounter = 0;
const uid = () => `${Date.now()}${uidCounter++}`;

const PIN = '5931';
const OP = 'Ravi';
const fx = {};

const asAdmin = (r) => r.set('Authorization', `Bearer ${adminToken}`);
const asStation = (r) => r.set('Authorization', `Bearer ${stationToken}`);

const page = (as = asAdmin, query = {}) => as(request(app).get('/api/stock')).query(query);
const inStitching = (as = asAdmin) => as(request(app).get('/api/stock-status/in-transit/stitching'));
const onOrder = (as = asAdmin) => as(request(app).get('/api/stock-status/in-transit/purchase-orders'));
// Admin -> Purchase Config -> Stock Setup: the links and the minimums, one
// table, one Save.
const stockSetup = (as = asAdmin) => as(request(app).get('/api/configurations/stock-setup'));
const saveSetup = (rows, as = asAdmin) => as(request(app).patch('/api/configurations/stock-setup')).send({ rows });
const scan = (keys) => asStation(request(app).post('/api/station/counts/today/scans'))
  .send({ operator: OP, floor_id: fx.floorId, keys: keys.map(String) });

const insertId = async (sql, args) => Number((await db.execute({ sql, args })).rows[0].id);
const sqlDate = async (expr) => (await db.execute(`SELECT ${expr} AS d`)).rows[0].d;
const rowOf = (body, kind, id) => body.rows.find((r) => r.kind === kind && r.id === id);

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
  const { rows } = await db.execute({ sql: 'SELECT label_key FROM label_keys WHERE batch_id = ? ORDER BY label_no', args: [draft.body.id] });
  return rows.map((r) => String(r.label_key));
}

async function userWithPages(pages) {
  const role = `SS Role ${uid()}`;
  const made = await asAdmin(request(app).post('/api/roles')).send({ name: role });
  expect(made.status).toBe(201);
  expect((await asAdmin(request(app).put(`/api/roles/${made.body.id}/permissions`)).send({ pages })).status).toBe(200);
  const username = `ss-user-${uid()}`;
  const id = await insertId(
    'INSERT INTO users (name, username, email, password_hash, is_first_login) VALUES (?, ?, ?, ?, 0) RETURNING id',
    ['SS User', username, `${username}@x.com`, bcrypt.hashSync('Viewer#Pass1', 4)],
  );
  await db.execute({ sql: 'INSERT INTO user_roles (user_id, role) VALUES (?, ?)', args: [id, role] });
  (fx.users ||= []).push({ id, role });
  const token = (await request(app).post('/api/auth/login').send({ username, password: 'Viewer#Pass1' })).body.accessToken;
  return (r) => r.set('Authorization', `Bearer ${token}`);
}

async function marketplacePo(status, lines) {
  const poId = `SSPO-${uid()}`;
  await db.execute({
    sql: `INSERT INTO marketplace_pos (po_id, vendor, vendor_po_id, po_date, status, created_by)
          VALUES (?, ?, ?, '2026-12-18', ?, ?)`,
    args: [poId, fx.marketVendor, `V-${poId}`, status, adminId],
  });
  for (const [i, [itemCode, qty]] of lines.entries()) {
    await db.execute({
      sql: 'INSERT INTO marketplace_po_lines (po_id, line_no, item_code, qty) VALUES (?, ?, ?, ?)',
      args: [poId, i + 1, itemCode, qty],
    });
  }
  return poId;
}

beforeAll(async () => {
  const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
  adminToken = login.body.accessToken;
  adminId = login.body.user.id;

  const tag = uid();
  fx.tag = tag;
  fx.marketVendor = `SSMarket${tag}`;
  fx.rawName = `SSRAW${tag}`;

  // Catalog rows by SQL (as stockValue.test.js does), except the Raw Material
  // item, whose taxonomy row the counts_as bulk upload needs.
  fx.rawItem = `SS Hanky ${tag}`;
  expect((await asAdmin(request(app).post('/api/configurations/outbound-products'))
    .send({ category: 'Raw Material', item_name: fx.rawItem, unit_metric: 'doz' })).status).toBe(201);
  const article = (category, item, variant, um) => insertId(
    'INSERT INTO packaging_raw_materials (category, item_name, variant, unit_metric) VALUES (?, ?, ?, ?) RETURNING id',
    [category, item, variant, um],
  );
  fx.hankyId = await article('Raw Material', fx.rawItem, `1200 ${fx.rawName}`, 'doz');
  fx.fabricId = await article('Raw Material', `SS Fabric ${tag}`, '', 'Taga');
  fx.boxId = await article('Packaging', `SS Box ${tag}`, '', 'pcs');
  fx.barcodeId = await article('Barcode', `SS Barcode ${tag}`, '', 'pcs');
  fx.tapeId = await article('Others', `SS Tape ${tag}`, '', 'pcs');

  fx.vendorId = await insertId('INSERT INTO outbound_vendors (name) VALUES (?) RETURNING id', [`SS Vendor ${tag}`]);
  for (const id of [fx.hankyId, fx.boxId, fx.tapeId]) {
    const { rows: [a] } = await db.execute({ sql: 'SELECT category, item_name, variant FROM packaging_raw_materials WHERE id = ?', args: [id] });
    await db.execute({
      sql: 'INSERT INTO outbound_vendor_articles (vendor_id, category, item_name, variant) VALUES (?, ?, ?, ?)',
      args: [fx.vendorId, a.category, a.item_name, a.variant || null],
    });
  }

  // The raw product, and a SKU of 6 of it + 1 box + 1 barcode, mapped to the
  // marketplace's item code.
  const raw = await asAdmin(request(app).post('/api/raw-products')).send({ name: fx.rawName, qty: 0 });
  expect(raw.status).toBe(201);
  fx.rawId = Number(raw.body.id);
  const sku = await asAdmin(request(app).post('/api/products')).send({
    sku_code: `SS-SKU-${tag}`,
    description: `Handkerchief - ${fx.rawName} (pack of 6)`,
    requirements: [{ raw_product_id: fx.rawId, qty: 6 }],
    packaging_requirements: [{ packaging_raw_material_id: fx.boxId, qty: 1 }],
    barcode_requirements: [{ packaging_raw_material_id: fx.barcodeId, qty: 1 }],
  });
  expect(sku.status).toBe(201);
  fx.skuId = Number(sku.body.id);
  fx.itemCode = `SSCODE${tag}`;
  expect((await asAdmin(request(app).post('/api/product-vendor-codes'))
    .send({ product_id: fx.skuId, vendor: fx.marketVendor, vendor_item_code: fx.itemCode })).status).toBe(201);

  // Open: 10 SKUs (60 pcs raw, 10 boxes, 10 barcodes) plus a line nobody mapped.
  // Closed and Deleted POs ask for far more and must count for nothing.
  fx.unmappedCode = `SSNOMAP${tag}`;
  fx.openPo = await marketplacePo('Open', [[fx.itemCode, 10], [fx.unmappedCode, 4]]);
  fx.closedPo = await marketplacePo('Closed', [[fx.itemCode, 500]]);
  fx.deletedPo = await marketplacePo('Deleted', [[fx.itemCode, 700]]);

  fx.floorId = await insertId(
    "INSERT INTO floors (name, warehouse_id) VALUES (?, (SELECT id FROM warehouses WHERE code = 'PCL')) RETURNING id",
    [`SS Floor ${tag}`],
  );

  await cleanStock();
  await db.execute('UPDATE barcode_station_settings SET pin_hash = NULL, pin_version = 0, failed_attempts = 0, locked_until = NULL WHERE id = 1');
  expect((await asAdmin(request(app).put('/api/configurations/barcode-station')).send({ pin: PIN })).status).toBe(200);
  stationToken = (await request(app).post('/api/station/session').send({ pin: PIN })).body.token;

  fx.yesterday = await sqlDate("date('now', '+5 hours', '+30 minutes', '-1 day')");

  // Hankies: 3 packs of 5 dozen. Boxes: 1 pack of 100. Tape: 1 pack of 12.
  fx.hanky = await batchWithKeys({ articleId: fx.hankyId, packSize: 5, labels: 3 });
  fx.box = await batchWithKeys({ articleId: fx.boxId, packSize: 100, labels: 1 });
  fx.tape = await batchWithKeys({ articleId: fx.tapeId, packSize: 12, labels: 1 });
});

afterAll(async () => {
  await cleanStock();
  await db.execute('UPDATE barcode_station_settings SET pin_hash = NULL, pin_version = 0, failed_attempts = 0, locked_until = NULL WHERE id = 1');
  await db.execute("DELETE FROM marketplace_po_lines WHERE po_id LIKE 'SSPO-%'");
  await db.execute("DELETE FROM marketplace_pos WHERE po_id LIKE 'SSPO-%'");
  await db.execute({ sql: 'DELETE FROM product_vendor_codes WHERE product_id = ?', args: [fx.skuId] });
  await db.execute({ sql: 'DELETE FROM products WHERE id = ?', args: [fx.skuId] });
  await db.execute({ sql: 'DELETE FROM outbound_vendor_articles WHERE vendor_id = ?', args: [fx.vendorId] });
  await db.execute({ sql: 'DELETE FROM outbound_vendors WHERE id = ?', args: [fx.vendorId] });
  await db.execute({ sql: "DELETE FROM packaging_raw_materials WHERE item_name LIKE 'SS %'" });
  await db.execute({ sql: "DELETE FROM outbound_products WHERE item_name LIKE 'SS %'" });
  await db.execute({ sql: "DELETE FROM raw_products WHERE name LIKE 'SSRAW%'" });
  await db.execute("DELETE FROM floors WHERE name LIKE 'SS Floor %'");
  if (fx.transit) {
    await db.execute({ sql: 'DELETE FROM stitching_entries WHERE origin_receipt_id IN (SELECT r.id FROM outbound_po_line_receipts r JOIN outbound_po_lines l ON l.id = r.line_id WHERE l.po_id = ?)', args: [fx.transit.poId] });
    await db.execute({ sql: 'DELETE FROM outbound_po_line_receipts WHERE line_id IN (SELECT id FROM outbound_po_lines WHERE po_id = ?)', args: [fx.transit.poId] });
    await db.execute({ sql: 'DELETE FROM outbound_po_lines WHERE po_id = ?', args: [fx.transit.poId] });
    await db.execute({ sql: 'DELETE FROM outbound_pos WHERE id = ?', args: [fx.transit.poId] });
    await db.execute({ sql: 'DELETE FROM outbound_vendor_articles WHERE vendor_id = ?', args: [fx.transit.vendorId] });
    await db.execute({ sql: 'DELETE FROM outbound_vendors WHERE id = ?', args: [fx.transit.vendorId] });
  }
  for (const { id, role } of fx.users || []) {
    await db.execute({ sql: 'DELETE FROM user_roles WHERE user_id = ?', args: [id] });
    await db.execute({ sql: 'DELETE FROM users WHERE id = ?', args: [id] });
    await db.execute({ sql: 'DELETE FROM role_permissions WHERE role = ?', args: [role] });
    await db.execute({ sql: 'DELETE FROM roles WHERE name = ?', args: [role] });
  }
});

describe('Stock status rules (mirrored in src/utils/stockStatus.js)', () => {
  test('Short below zero, Below minimum under the minimum, else OK -- never overstocked', () => {
    expect(STOCK_STATUS).toEqual({ SHORT: 'Short', BELOW_MIN: 'Below minimum', OK: 'OK' });
    expect(stockStatusOf(-1, null)).toBe('Short');
    expect(stockStatusOf(-1, 0)).toBe('Short');
    expect(stockStatusOf(0, null)).toBe('OK');
    expect(stockStatusOf(-0.004, null)).toBe('OK');
    expect(stockStatusOf(50, 100)).toBe('Below minimum');
    expect(stockStatusOf(100, 100)).toBe('OK');
    expect(stockStatusOf(1e9, 100)).toBe('OK');
    expect(stockStatusOf(5, '')).toBe('OK');
  });

  test('minimum: blank clears it, otherwise a number >= 0 with at most 3 decimals', () => {
    expect(MIN_STOCK_DECIMALS).toBe(3);
    expect(MIN_STOCK_MAX).toBe(100000000);
    expect(minStockError('')).toBeNull();
    expect(minStockError(null)).toBeNull();
    expect(minStockError('0')).toBeNull();
    expect(minStockError('12.125')).toBeNull();
    expect(minStockError('abc')).toBe('Minimum must be a number >= 0');
    expect(minStockError('-1')).toBe('Minimum must be a number >= 0');
    expect(minStockError(MIN_STOCK_MAX + 1)).toBe(`Minimum cannot be more than ${MIN_STOCK_MAX}`);
    expect(minStockError('1.2345')).toBe('Minimum can have at most 3 decimal places');
  });

  test('pieces: dozens x 12, pieces as they are, anything else has none', () => {
    expect(toPieces(5, 'doz')).toBe(60);
    expect(toPieces(2.5, 'Dozen')).toBe(30);
    expect(toPieces(7, 'pcs')).toBe(7);
    expect(toPieces(3, 'Taga')).toBeNull();
    expect(toPieces(3, 'kg')).toBeNull();
  });

  test('only a Raw Material article in dozens or pieces can count as a raw product', () => {
    expect(rawLinkError({ category: 'Raw Material', unit_metric: 'doz' })).toBeNull();
    expect(rawLinkError({ category: 'raw material', unit_metric: 'pcs' })).toBeNull();
    expect(rawLinkError({ category: 'Raw Material', unit_metric: 'Taga' }))
      .toBe('Only articles counted in dozens or pieces can count as a raw product');
    expect(rawLinkError({ category: 'Packaging', unit_metric: 'pcs' })).toBe('Only Raw Material articles can count as a raw product');
    expect(rawLinkError({ category: 'Others', unit_metric: 'pcs' })).toBe('Only Raw Material articles can count as a raw product');
  });
});

describe('Link suggestions (server only)', () => {
  // The real catalog's shapes (prod, 2026-12-20).
  const raws = [
    { id: 1, name: 'WB', descriptions: ['Handkerchief - White Border (pack of 6)'] },
    { id: 2, name: 'LM', descriptions: ['Handkerchief-Light colour (pack of 6)'] },
    { id: 3, name: 'TaraCol', descriptions: ['Handkercheif - Tara Colour (pack of 3)'] },
    { id: 4, name: 'TaraChq', descriptions: ['Handkerchief - Tara Checks Multicolour (Pack of 3)'] },
    { id: 5, name: 'SY', descriptions: ['Handkercheif - Silky Multicolour Ladies (pack of 3)'] },
    { id: 6, name: 'Ankle Socks - Black', descriptions: ['Socks - Ankle Black (pack of 3)'] },
    { id: 7, name: 'Full Socks - Black', descriptions: [] },
    { id: 8, name: 'Woolen Socks - Full - Black', descriptions: [] },
    { id: 9, name: 'Woolen Socks - Cream - Full', descriptions: [] },
    { id: 10, name: 'Woolen Socks - Full - Cream', descriptions: [] },
    { id: 11, name: 'Bandana - White', descriptions: [] },
    { id: 12, name: 'Caps- Grey', descriptions: [] },
  ];
  const keyed = rawProductKeys(raws);
  const hanky = (variant) => ({ category: 'Raw Material', item_name: 'Handkerchief', variant, unit_metric: 'doz' });
  const socks = (variant) => ({ category: 'Raw Material', item_name: 'Socks', variant, unit_metric: 'doz' });

  test.each([
    [hanky('1200 WB'), 1],
    [hanky('1500 WB Big'), 1],
    [hanky('White Border - 25 dz'), 1],
    [hanky('Light Color - 25 dz'), 2],
    [hanky('Tara Color 25dz'), 3],
    [hanky('Tara Checks 25 doz'), 4],
    [hanky('Silky'), 5],
    [socks('Ankle Crown Black'), 6],
    [socks('Ankle Stripe Black'), 6],
    [socks('Woollen Full Black'), 8],
    [{ category: 'Raw Material', item_name: 'Bandana', variant: 'White', unit_metric: 'doz' }, 11],
    [{ category: 'Raw Material', item_name: 'Caps', variant: 'Grey', unit_metric: 'pcs' }, 12],
  ])('%o -> raw product %i', (article, expected) => {
    expect(suggestRawProduct(article, keyed)).toBe(expected);
  });

  test('a tie, no match, or an article that cannot link suggests nothing', () => {
    expect(suggestRawProduct(socks('Woollen Full  Cream'), keyed)).toBeNull();
    expect(suggestRawProduct(hanky('1000 WW'), keyed)).toBeNull();
    expect(suggestRawProduct(hanky('Ladies Lotus'), keyed)).toBeNull();
    expect(suggestRawProduct({ ...hanky('1200 WB'), unit_metric: 'Taga' }, keyed)).toBeNull();
    expect(suggestRawProduct({ ...hanky('1200 WB'), category: 'Packaging' }, keyed)).toBeNull();
  });
});

describe('The Stock page: live stock against open POs', () => {
  test('nobody signed in is 401; In transit needs Procurement Status, and without it the page has no need, after or status', async () => {
    expect((await request(app).get('/api/stock-status/in-transit/stitching')).status).toBe(401);
    const asStockOnly = await userWithPages({ stock: 'view' });
    expect((await inStitching(asStockOnly)).status).toBe(403);
    expect((await onOrder(asStockOnly)).status).toBe(403);
    const res = await page(asStockOnly);
    expect(res.status).toBe(200);
    expect(res.body.sees).toEqual({ past: false, need: false, value: false });
    expect(JSON.stringify(res.body.rows)).not.toMatch(/"(need|after|status|pos|min_stock|rate|value)"/);
    expect(res.body).not.toHaveProperty('unmapped_samples');
    // A page that has nothing to do with stock opens none of it.
    expect((await page(await userWithPages({ products: 'edit' }))).status).toBe(403);
    // Procurement Status alone: need, but no past day and no rupees.
    const asProcurement = await userWithPages({ procurement: 'view' });
    expect((await page(asProcurement)).body.sees).toEqual({ past: false, need: true, value: false });
    expect((await inStitching(asProcurement)).status).toBe(200);
  });

  test('the page has nothing to write, and the old setup routes are gone', async () => {
    expect((await asAdmin(request(app).patch('/api/stock-status/minimum')).send({ kind: 'raw', id: fx.rawId, min_stock: 1 })).status).toBe(404);
    expect((await asAdmin(request(app).patch('/api/packaging-raw-materials/raw-links')).send({ links: [] })).status).toBe(404);
    expect((await asAdmin(request(app).patch('/api/configurations/stock-setup/links')).send({ links: [] })).status).toBe(404);
    expect((await asAdmin(request(app).patch('/api/configurations/stock-setup/minimum')).send({ kind: 'raw', id: fx.rawId, min_stock: 1 })).status).toBe(404);
  });

  test('stock is live: yesterday’s count, plus whatever today’s scans add', async () => {
    // Day X: packs 1 and 2, the box and the tape. Day Y = yesterday: pack 1
    // only. Today: pack 2 turns up again and pack 3 is scanned for the first
    // time. All three are in stock. The box and tape, never seen since X, are
    // gone.
    expect((await scan([fx.hanky[0], fx.box[0]])).status).toBe(200);
    await scan([fx.hanky[1], fx.tape[0]]);
    expect(rowOf((await page()).body, 'article', fx.boxId)).toMatchObject({ packs: 1, qty: 100, need: 10, after: 90, status: 'OK' });
    await nextDay();
    await scan([fx.hanky[0]]);
    await nextDay();
    await scan([fx.hanky[1], fx.hanky[2]]);

    const res = await page();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ live: true, last_count: fx.yesterday, scanned_today: 2 });
    // Not linked yet: its own row, and nothing can be set against it.
    expect(rowOf(res.body, 'article', fx.hankyId)).toMatchObject({
      section: 'raw', packs: 3, qty: 15, unit: 'doz', need: null, after: null, status: 'Not linked',
    });
    // The box and tape went out on the last count: a row each, at no stock.
    expect(rowOf(res.body, 'article', fx.boxId)).toMatchObject({
      section: 'packaging', packs: 0, qty: 0, out_packs: 1, need: 10, after: -10, status: 'Short',
      floors: [{ floor_id: fx.floorId, packs: 0, out_packs: 1, out_qty: 100 }],
    });
    expect(rowOf(res.body, 'article', fx.tapeId)).toMatchObject({ packs: 0, out_packs: 1, need: 0, after: 0, status: 'OK' });
  });

  test('a past day has stock only: open POs belong to no past day', async () => {
    const res = await page(asAdmin, { date: fx.yesterday });
    expect(res.body).toMatchObject({ live: false, sees: { need: false } });
    // Held yesterday: pack 1, and pack 2, missed that day but found today.
    expect(rowOf(res.body, 'article', fx.hankyId)).toMatchObject({ packs: 2, qty: 10 });
    expect(JSON.stringify(res.body.rows)).not.toMatch(/"(need|after|status|pos)"/);
    expect(res.body.rows.some((r) => r.kind === 'raw')).toBe(false);
  });

  test('demand is Open POs only, per PO, and an unmapped line is reported', async () => {
    const res = await page();
    const box = rowOf(res.body, 'article', fx.boxId);
    expect(box).toMatchObject({ need: 10, after: -10, status: 'Short' });
    expect(box.pos).toEqual([{ po_id: fx.openPo, vendor: fx.marketVendor, po_date: '2026-12-18', qty: 10 }]);
    expect(rowOf(res.body, 'article', fx.barcodeId)).toMatchObject({ section: 'barcode', qty: 0, need: 10, status: 'Short' });
    expect(rowOf(res.body, 'raw', fx.rawId)).toMatchObject({ section: 'raw', unit: 'pcs', qty: 0, need: 60, after: null, status: 'Not linked', articles: [] });
    expect(res.body.open_po_count).toBeGreaterThanOrEqual(1);
    expect(res.body.unmapped_samples).toEqual(expect.arrayContaining([
      expect.objectContaining({ po_id: fx.openPo, item_code: fx.unmappedCode, qty: 4 }),
    ]));
  });

  test('demand read once and multiplied here equals the joins in SQL', async () => {
    // A SKU naming one box twice over (packaging and barcode recipes share the
    // id space), on a second PO with a repeated line and one with no lines.
    const sku = await asAdmin(request(app).post('/api/products')).send({
      sku_code: `SS-SKU2-${fx.tag}`, description: 'Second', requirements: [{ raw_product_id: fx.rawId, qty: 2 }],
      packaging_requirements: [{ packaging_raw_material_id: fx.boxId, qty: 3 }],
      barcode_requirements: [{ packaging_raw_material_id: fx.barcodeId, qty: 1 }],
    });
    expect(sku.body).toHaveProperty('id');
    const code = `SSCODE2${fx.tag}`;
    await asAdmin(request(app).post('/api/product-vendor-codes')).send({ product_id: Number(sku.body.id), vendor: fx.marketVendor, vendor_item_code: code });
    const extra = [await marketplacePo('Open', [[code, 7], [fx.itemCode, 1], [code, 2]]), await marketplacePo('Open', [])];
    try {
      const joined = async (recipe, idCol) => (await db.execute(`
        SELECT ${idCol} AS id, po.po_id, po.vendor, po.po_date, SUM(l.qty * req.qty) AS qty
          FROM marketplace_pos po
          JOIN marketplace_po_lines l    ON l.po_id = po.po_id
          JOIN product_vendor_codes pvc  ON pvc.vendor = po.vendor AND pvc.vendor_item_code = l.item_code
          JOIN products p                ON p.id = pvc.product_id
          JOIN ${recipe} req            ON req.product_id = p.id
         WHERE po.status = 'Open' GROUP BY ${idCol}, po.po_id`)).rows
        .map((r) => [Number(r.id), r.po_id, r.vendor, r.po_date, Number(r.qty)]);
      const flat = (items) => [...items].flatMap(([id, d]) => d.pos.map((p) => [id, p.po_id, p.vendor, p.po_date, p.qty]));
      const order = (a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1]));
      const d = await openDemand();
      const articles = await joined(`(SELECT product_id, packaging_raw_material_id, qty FROM product_packaging_requirements
        UNION ALL SELECT product_id, packaging_raw_material_id, qty FROM product_barcode_requirements)`, 'req.packaging_raw_material_id');
      expect(articles.length).toBeGreaterThan(2);
      expect(flat(d.articles).sort(order)).toEqual(articles.sort(order));
      expect(flat(d.raw).sort(order)).toEqual((await joined('product_requirements', 'req.raw_product_id')).sort(order));
      expect(d.articles.get(fx.boxId).total).toBe(10 + 27 + 1);
      expect(d.open_po_count).toBe(Number((await db.execute("SELECT COUNT(*) AS n FROM marketplace_pos WHERE status = 'Open'")).rows[0].n));
      expect(d.unmapped.filter((u) => u.item_code === fx.unmappedCode)).toHaveLength(1);
    } finally {
      for (const po of extra) {
        await db.execute({ sql: 'DELETE FROM marketplace_po_lines WHERE po_id = ?', args: [po] });
        await db.execute({ sql: 'DELETE FROM marketplace_pos WHERE po_id = ?', args: [po] });
      }
      await db.execute({ sql: 'DELETE FROM product_vendor_codes WHERE product_id = ?', args: [Number(sku.body.id)] });
      await db.execute({ sql: 'DELETE FROM products WHERE id = ?', args: [Number(sku.body.id)] });
    }
  });

  test('the page counts the Raw Material articles in stock not yet linked; Stock Setup lists every article, with a suggestion where it may link', async () => {
    expect((await page()).body.unlinked_count).toBe(1);
    const res = await stockSetup();
    expect(res.status).toBe(200);
    expect(res.body.stock_date).toBe(fx.yesterday);
    expect(res.body).not.toHaveProperty('links');
    expect(res.body).not.toHaveProperty('minimums');
    const row = (id) => res.body.rows.find((r) => r.id === id);
    expect(row(fx.hankyId)).toMatchObject({
      section: 'raw', linkable: true, packs: 2, qty: 10, unit_metric: 'doz',
      raw_product_id: null, raw_product_name: null, suggested_raw_product_id: fx.rawId, min_stock: null,
    });
    // Every other article the Stock page lists is a row too, in its category's
    // section, with nothing to link -- the barcode though never stickered,
    // since a recipe names it.
    expect(row(fx.tapeId)).toMatchObject({ section: 'others', linkable: false, suggested_raw_product_id: null, unit_metric: 'pcs' });
    expect(row(fx.boxId)).toMatchObject({ section: 'packaging', linkable: false });
    expect(row(fx.barcodeId)).toMatchObject({ section: 'barcode', linkable: false, packs: 0 });
    // Never stickered, in no recipe, no minimum: the Taga fabric is no row.
    expect(row(fx.fabricId)).toBeUndefined();
    // A raw product is no row of its own: its minimum is its articles'.
    expect(res.body.rows.some((r) => r.label === fx.rawName)).toBe(false);
    const order = ['raw', 'packaging', 'barcode', 'others'];
    const sections = res.body.rows.map((r) => order.indexOf(r.section));
    expect(sections).toEqual([...sections].sort((a, b) => a - b));
    expect(res.body.raw_products).toEqual(expect.arrayContaining([{ id: fx.rawId, name: fx.rawName }]));
  });

  test('Stock Setup needs Purchase Config: Procurement Status is not enough', async () => {
    const asProcurement = await userWithPages({ procurement: 'edit' });
    expect((await stockSetup(asProcurement)).status).toBe(403);
    const asConfigViewer = await userWithPages({ purchase_config: 'view' });
    expect((await stockSetup(asConfigViewer)).status).toBe(200);
  });
});

describe('Linking articles to raw products (Stock Setup)', () => {
  test('refuses Packaging, Taga, an unknown raw product, a missing or repeated article -- and saves nothing', async () => {
    expect((await saveSetup([{ id: fx.boxId, raw_product_id: fx.rawId }])).body.message)
      .toBe(`SS Box ${fx.tag}: Only Raw Material articles can count as a raw product`);
    expect((await saveSetup([{ id: fx.fabricId, raw_product_id: fx.rawId }])).body.message)
      .toBe(`SS Fabric ${fx.tag}: Only articles counted in dozens or pieces can count as a raw product`);
    const bad = await saveSetup([{ id: fx.hankyId, raw_product_id: fx.rawId }, { id: fx.boxId, raw_product_id: fx.rawId }]);
    expect(bad.status).toBe(400);
    expect((await saveSetup([{ id: fx.hankyId, raw_product_id: 99999999 }])).status).toBe(400);
    expect((await saveSetup([{ id: 99999999, raw_product_id: fx.rawId }])).status).toBe(404);
    expect((await saveSetup([{ id: fx.hankyId, raw_product_id: null }, { id: fx.hankyId, raw_product_id: fx.rawId }])).body.message)
      .toBe('An article is listed twice');
    expect((await saveSetup([])).body.message).toBe('rows must be a non-empty array');
    const { rows } = await db.execute({ sql: 'SELECT raw_product_id FROM packaging_raw_materials WHERE id = ?', args: [fx.hankyId] });
    expect(rows[0].raw_product_id).toBeNull();
  });

  test('needs Purchase Config edit -- not Packaging Items, not Procurement Status, not Purchase Config view', async () => {
    for (const pages of [{ packaging: 'edit' }, { procurement: 'edit' }, { purchase_config: 'view' }]) {
      const as = await userWithPages(pages);
      expect((await saveSetup([{ id: fx.hankyId, raw_product_id: fx.rawId }], as)).status).toBe(403);
    }
    // Purchase Config edit may save -- here a no-op, the hanky still unlinked.
    const asConfigEditor = await userWithPages({ purchase_config: 'edit' });
    const ok = await saveSetup([{ id: fx.hankyId, raw_product_id: null }], asConfigEditor);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ updated: 0 });
  });

  test('a link moves the stock under the raw product, in pieces, and is audited', async () => {
    const res = await saveSetup([{ id: fx.hankyId, raw_product_id: fx.rawId }]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ updated: 1 });
    // Saving the same again changes nothing.
    expect((await saveSetup([{ id: fx.hankyId, raw_product_id: fx.rawId }])).body).toEqual({ updated: 0 });

    const { rows: audit } = await db.execute({
      sql: "SELECT action_type, description FROM audit_logs WHERE entity_type = 'packaging_raw_material' AND entity_id = ? ORDER BY id DESC LIMIT 1",
      args: [fx.hankyId],
    });
    expect(audit[0]).toMatchObject({ action_type: 'PACKAGING_RAW_MATERIAL_RAW_LINK', description: `${fx.rawItem} · 1200 ${fx.rawName} counts as raw product ${fx.rawName}` });

    const hand = await page();
    expect(rowOf(hand.body, 'article', fx.hankyId)).toBeUndefined();
    expect(hand.body.unlinked_count).toBe(0);
    // 3 packs x 5 dozen = 180 pcs, against 60 pcs for the open PO.
    const raw = rowOf(hand.body, 'raw', fx.rawId);
    expect(raw).toMatchObject({ qty: 180, packs: 3, need: 60, after: 120, status: 'OK' });
    expect(raw.articles).toEqual([expect.objectContaining({
      id: fx.hankyId, label: `${fx.rawItem} · 1200 ${fx.rawName}`, unit: 'doz', packs: 3, qty: 15, min_stock: null,
      floors: [expect.objectContaining({ floor_id: fx.floorId, packs: 3, qty: 15 })],
    })]);
    // With no need to show, it is a row like any other.
    const flat = (await page(asAdmin, { date: fx.yesterday })).body;
    expect(rowOf(flat, 'article', fx.hankyId)).toMatchObject({ packs: 2 });

    // Stock Setup still lists it -- linked now, with no suggestion -- and it
    // keeps a minimum of its own (none yet).
    const setup = (await stockSetup()).body;
    expect(setup.rows.find((u) => u.id === fx.hankyId))
      .toMatchObject({ section: 'raw', raw_product_id: fx.rawId, raw_product_name: fx.rawName, suggested_raw_product_id: null, min_stock: null });
  });

  test('Packaging Items no longer sets a link, and will not edit a linked article into one that cannot be', async () => {
    const variant = `1200 ${fx.rawName}`;
    // A raw_product_id sent to Packaging Items is ignored: the link stays.
    const same = await asAdmin(request(app).put(`/api/packaging-raw-materials/${fx.hankyId}`))
      .send({ category: 'Raw Material', item_name: fx.rawItem, variant, raw_product_id: null });
    expect(same.status).toBe(200);
    expect(same.body).not.toHaveProperty('raw_product_name');
    const { rows: [kept] } = await db.execute({ sql: 'SELECT raw_product_id FROM packaging_raw_materials WHERE id = ?', args: [fx.hankyId] });
    expect(kept.raw_product_id).toBe(fx.rawId);

    // Moved to Others, it could no longer count as a raw product: refused.
    expect((await asAdmin(request(app).post('/api/configurations/outbound-products'))
      .send({ category: 'Others', item_name: fx.rawItem, unit_metric: 'doz' })).status).toBe(201);
    const moved = await asAdmin(request(app).put(`/api/packaging-raw-materials/${fx.hankyId}`))
      .send({ category: 'Others', item_name: fx.rawItem, variant });
    expect(moved.status).toBe(400);
    expect(moved.body.message).toBe(`${fx.rawItem} · ${variant} counts as ${fx.rawName} — unlink it under Admin → Purchase Config → Stock Setup first`);

    // And a bulk upload's counts_as column means nothing any more.
    const bulk = await asAdmin(request(app).post('/api/packaging-raw-materials/bulk')).send({ rows: [
      { category: 'Raw Material', item_name: fx.rawItem, variant: 'SS bulk one', counts_as: fx.rawName },
    ] });
    expect(bulk.body).toMatchObject({ inserted: 1, skipped: [] });
    const { rows: [fresh] } = await db.execute("SELECT raw_product_id FROM packaging_raw_materials WHERE variant = 'SS bulk one'");
    expect(fresh.raw_product_id).toBeNull();
  });
});

describe('Minimums (Stock Setup): per article, in its own unit', () => {
  test('validated with the mirrored messages, prefixed with the article -- all or none', async () => {
    const tape = `SS Tape ${fx.tag}`;
    expect((await saveSetup([{ id: fx.tapeId, min_stock: '-5' }])).body.message).toBe(`${tape}: Minimum must be a number >= 0`);
    expect((await saveSetup([{ id: fx.tapeId, min_stock: '1.2345' }])).body.message).toBe(`${tape}: Minimum can have at most 3 decimal places`);
    expect((await saveSetup([{ id: fx.tapeId, min_stock: MIN_STOCK_MAX + 1 }])).body.message).toBe(`${tape}: Minimum cannot be more than ${MIN_STOCK_MAX}`);
    // A good minimum beside a bad link: neither is saved.
    expect((await saveSetup([{ id: fx.tapeId, min_stock: 5 }, { id: fx.boxId, raw_product_id: fx.rawId }])).status).toBe(400);
    const { rows } = await db.execute({ sql: 'SELECT min_stock FROM packaging_raw_materials WHERE id = ?', args: [fx.tapeId] });
    expect(rows[0].min_stock).toBeNull();
  });

  test('needs Purchase Config edit; Procurement Status edit is not enough', async () => {
    const asProcurement = await userWithPages({ procurement: 'edit' });
    expect((await page(asProcurement)).status).toBe(200);
    expect((await saveSetup([{ id: fx.tapeId, min_stock: 24 }], asProcurement)).status).toBe(403);
    const asConfigViewer = await userWithPages({ purchase_config: 'view' });
    expect((await saveSetup([{ id: fx.tapeId, min_stock: 24 }], asConfigViewer)).status).toBe(403);
  });

  test("an article's minimum above what is left is Below minimum; cleared, it is OK again -- both audited", async () => {
    const set = await saveSetup([{ id: fx.tapeId, min_stock: '24' }]);
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ updated: 1 });
    expect(rowOf((await page()).body, 'article', fx.tapeId)).toMatchObject({ qty: 0, min_stock: 24, status: 'Below minimum' });
    expect((await stockSetup()).body.rows.find((r) => r.id === fx.tapeId)).toMatchObject({ min_stock: 24, unit_metric: 'pcs' });
    // The same again writes nothing.
    expect((await saveSetup([{ id: fx.tapeId, min_stock: 24 }])).body).toEqual({ updated: 0 });

    expect((await saveSetup([{ id: fx.tapeId, min_stock: '' }])).body).toEqual({ updated: 1 });
    expect(rowOf((await page()).body, 'article', fx.tapeId)).toMatchObject({ min_stock: null, status: 'OK' });

    const { rows } = await db.execute({
      sql: "SELECT description FROM audit_logs WHERE action_type = 'STOCK_MINIMUM_UPDATE' AND entity_type = 'packaging_raw_material' AND entity_id = ? ORDER BY id",
      args: [fx.tapeId],
    });
    expect(rows.map((r) => r.description)).toEqual([
      `Set the stock minimum for Others / SS Tape ${fx.tag} to 24 pcs`,
      `Cleared the stock minimum for Others / SS Tape ${fx.tag}`,
    ]);
  });

  test("a raw product's minimum is its linked articles', in pieces, added up", async () => {
    // The hanky counts as the raw product (linked above) and still takes a
    // minimum of its own: 12 doz = 144 pcs, against 120 pcs left after the PO.
    expect((await saveSetup([{ id: fx.hankyId, min_stock: 12 }])).body).toEqual({ updated: 1 });
    const raw = rowOf((await page()).body, 'raw', fx.rawId);
    expect(raw).toMatchObject({ qty: 180, after: 120, min_stock: 144, status: 'Below minimum' });
    expect(raw.articles).toEqual([expect.objectContaining({ id: fx.hankyId, min_stock: 12 })]);

    // A second article, in pieces, linked and given a minimum in one row: its
    // 6 pcs are added, and each change is its own audit row.
    const loose = await insertId(
      "INSERT INTO packaging_raw_materials (category, item_name, variant, unit_metric) VALUES ('Raw Material', ?, 'SS loose', 'pcs') RETURNING id",
      [fx.rawItem],
    );
    expect((await saveSetup([{ id: loose, raw_product_id: fx.rawId, min_stock: 6 }])).body).toEqual({ updated: 1 });
    expect(rowOf((await page()).body, 'raw', fx.rawId)).toMatchObject({ min_stock: 150, status: 'Below minimum' });
    const { rows: audits } = await db.execute({
      sql: "SELECT action_type FROM audit_logs WHERE entity_type = 'packaging_raw_material' AND entity_id = ? ORDER BY id",
      args: [loose],
    });
    expect(audits.map((a) => a.action_type)).toEqual(['PACKAGING_RAW_MATERIAL_RAW_LINK', 'STOCK_MINIMUM_UPDATE']);

    // Both cleared, the raw product has none and is OK again.
    expect((await saveSetup([{ id: fx.hankyId, min_stock: '' }, { id: loose, raw_product_id: null, min_stock: null }])).body).toEqual({ updated: 2 });
    expect(rowOf((await page()).body, 'raw', fx.rawId)).toMatchObject({ min_stock: null, status: 'OK' });
  });

  test('a section reads Short first, then Below minimum, then OK, then Not linked', async () => {
    const { rows } = (await page()).body;
    const order = ['raw', 'packaging', 'barcode', 'others'];
    const sections = rows.map((r) => order.indexOf(r.section));
    expect(sections).toEqual([...sections].sort((a, b) => a - b));
    const rank = { Short: 0, 'Below minimum': 1, OK: 2, 'Not linked': 3 };
    for (const section of order) {
      const ranks = rows.filter((r) => r.section === section).map((r) => rank[r.status]);
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    }
  });

  test('deleting a raw product unlinks its articles rather than failing', async () => {
    const temp = await asAdmin(request(app).post('/api/raw-products')).send({ name: `SSRAW temp ${fx.tag}`, qty: 0 });
    const articleId = await insertId(
      "INSERT INTO packaging_raw_materials (category, item_name, variant, unit_metric) VALUES ('Raw Material', ?, 'SS temp', 'doz') RETURNING id",
      [fx.rawItem],
    );
    expect((await saveSetup([{ id: articleId, raw_product_id: temp.body.id }])).status).toBe(200);
    await db.execute({ sql: 'DELETE FROM raw_products WHERE id = ?', args: [temp.body.id] });
    const { rows } = await db.execute({ sql: 'SELECT raw_product_id FROM packaging_raw_materials WHERE id = ?', args: [articleId] });
    expect(rows[0].raw_product_id).toBeNull();
  });
});

describe('In Transit: stitching, and Purchase Orders', () => {
  // Every party's row for plain fabric at Processing, summed: other suites may
  // have left lots of the same article behind.
  const fabricRows = (body) => body.rows.filter((r) => r.item_name === 'Handkerchief - Bundle Fabric' && r.stage === 'Processing' && !r.variant);
  const fabricQty = async () => {
    const res = await inStitching();
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(res.body.rows.length);
    const rows = fabricRows(res.body);
    return { body: res.body, balance: rows.reduce((s, r) => s + r.balance, 0), lots: rows.reduce((s, r) => s + r.lots, 0) };
  };

  test('a lot still at Processing is in transit (stitching), in metres; its line not fully received is a Purchase Order in transit', async () => {
    const before = await fabricQty();

    await db.execute({ sql: "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'Warehouse_POC')", args: [adminId] });
    const vendor = await asAdmin(request(app).post('/api/outbound-vendors')).send({
      name: `SS Transit Vendor ${uid()}`,
      articles: [{ category: 'Raw Material', item_name: 'Handkerchief - Bundle Fabric' }],
    });
    expect(vendor.status).toBe(201);
    const po = await asAdmin(request(app).post('/api/outbound-pos')).send({
      vendor_id: vendor.body.id, po_date: '2026-12-18', approved_by: adminId, approval_date: '2026-12-18',
      lines: [{ line_no: 1, category: 'Raw Material', item_name: 'Handkerchief - Bundle Fabric', qty: 50, rate: 40 }],
    });
    expect(po.status).toBe(201);
    fx.transit = { poId: po.body.id, vendorId: vendor.body.id };
    const detail = await asAdmin(request(app).get(`/api/outbound-pos/${po.body.id}`));
    const line = detail.body.lines[0];
    const receipt = await asAdmin(request(app).post(`/api/outbound-pos/${po.body.id}/lines/${line.id}/receipts`)).send({
      received_qty: 7, received_rate: 40, bill_no: `SSB-${uid()}`, checked_by: adminId,
      qty_in_metres: 100, incoming_no: uid(), incoming_stage: 'Processing',
      stage_party_name: (await stageHolder()).name,
    });
    expect({ status: receipt.status, message: receipt.body.message }).toEqual({ status: 201, message: undefined });

    const after = await fabricQty();
    expect(after.balance - before.balance).toBeCloseTo(100, 2);
    expect(after.lots - before.lots).toBe(1);
    expect(fabricRows(after.body).every((r) => r.balance_unit === 'm')).toBe(true);
    // Stock and sold goods are never in transit.
    expect(after.body.rows.every((r) => ['Processing', 'Stitching', 'Packing'].includes(r.stage))).toBe(true);

    const orders = await onOrder();
    expect(orders.status).toBe(200);
    expect(orders.body.total).toBe(orders.body.rows.length);
    const pending = orders.body.rows.find((l) => l.po_id === po.body.id);
    expect(pending).toMatchObject({ vendor_name: vendor.body.name, ordered: 50, approved: true, unit_metric: line.unit_metric });
    expect(pending.received).toBeGreaterThan(0);
    expect(pending.pending).toBeCloseTo(pending.ordered - pending.received - pending.short, 3);
  });

  test('a line fully received is no longer in transit', async () => {
    const detail = await asAdmin(request(app).get(`/api/outbound-pos/${fx.transit.poId}`));
    const line = detail.body.lines[0];
    await db.execute({ sql: 'UPDATE outbound_po_lines SET short = ? WHERE id = ?', args: [Number(line.qty) - Number(line.received), line.id] });
    const res = await onOrder();
    expect(res.body.rows.find((l) => l.po_id === fx.transit.poId)).toBeUndefined();
  });
});
