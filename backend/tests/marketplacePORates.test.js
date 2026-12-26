const request = require('supertest');
const app = require('../app');
const { db } = require('./helpers/db');

// The rate and GST % of a PO line (migration 116): kept on import for RAMS, and
// NEVER displayed by ROMS (the user, 2026-12-26) -- not on a page's data, not in
// the audit log.
const TOKEN = 'test-integration-token-rates-012345';
let token;
let savedToken;
let n = 0;
const uid = () => `${Date.now()}-${n++}`;
const A = (r) => r.set('Authorization', `Bearer ${token}`);

const LINES = [
  { line_no: 1, item_code: 'RATE-A', qty: 20, rate: 73.4973, gst_pct: 5 },
  { line_no: 2, item_code: 'RATE-B', qty: 10, rate: 157.142857142, gst_pct: 18 },
];
const importPO = async (lines = LINES, vendor_po_id = `RT-${uid()}`) => {
  const res = await A(request(app).post('/api/marketplace-pos')).send({
    vendor: 'Blinkit', vendor_po_id, po_date: '2026-12-26', city: 'Delhi', lines,
  });
  expect([200, 201]).toContain(res.status);
  return res.body.po_id;
};
const stored = async (poId) => (await db.execute({
  sql: 'SELECT item_code, qty, rate, gst_pct FROM marketplace_po_lines WHERE po_id = ? ORDER BY line_no', args: [poId],
})).rows.map(r => ({ ...r }));
const MONEY = /rate|gst|tax|price|amount|73\.4973|157\.14/i;

beforeAll(async () => {
  savedToken = process.env.INTEGRATION_TOKEN;
  process.env.INTEGRATION_TOKEN = TOKEN;
  const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
  token = login.body.accessToken;
  await db.execute("INSERT OR IGNORE INTO vendors (name, is_active, has_parser) VALUES ('Blinkit', 1, 1)");
});
afterAll(() => {
  if (savedToken === undefined) delete process.env.INTEGRATION_TOKEN;
  else process.env.INTEGRATION_TOKEN = savedToken;
});

describe('PO line rates', () => {
  test('an import keeps them, and RAMS reads them from the lines reference', async () => {
    const poId = await importPO();
    expect(await stored(poId)).toEqual([
      { item_code: 'RATE-A', qty: 20, rate: 73.4973, gst_pct: 5 },
      { item_code: 'RATE-B', qty: 10, rate: 157.142857, gst_pct: 18 },
    ]);
    const first = await request(app).get('/api/integration/refs/lines').set('Authorization', `Bearer ${TOKEN}`).query({ page_size: 1000 });
    const pages = Math.ceil(first.body.total / 1000);
    const rows = [...first.body.rows];
    for (let page = 2; page <= pages; page++) {
      rows.push(...(await request(app).get('/api/integration/refs/lines').set('Authorization', `Bearer ${TOKEN}`).query({ page_size: 1000, page })).body.rows);
    }
    expect(rows.filter(r => r.po_id === poId)).toEqual([
      expect.objectContaining({ item_code: 'RATE-A', rate: 73.4973, gst_pct: 5 }),
      expect.objectContaining({ item_code: 'RATE-B', rate: 157.142857, gst_pct: 18 }),
    ]);
  });

  test('a PO typed by hand has none, and a value that is not a rate is dropped', async () => {
    const poId = await importPO([{ line_no: 1, item_code: 'RATE-A', qty: 5 }, { line_no: 2, item_code: 'RATE-B', qty: 5, rate: 'x', gst_pct: -5 }]);
    expect((await stored(poId)).map(l => [l.rate, l.gst_pct])).toEqual([[null, null], [null, null]]);
  });

  test('editing the PO keeps each item\'s rate, though the page never had it', async () => {
    const poId = await importPO();
    const { body: page } = await A(request(app).get(`/api/marketplace-pos/${poId}`));
    const res = await A(request(app).patch(`/api/marketplace-pos/${poId}`)).send({
      po_date: page.po_date, city: 'Pune',
      lines: [{ ...page.lines[1], qty: 7 }, page.lines[0], { line_no: 3, item_code: 'RATE-NEW', qty: 1 }],
    });
    expect(res.status).toBe(200);
    const byCode = Object.fromEntries((await stored(poId)).map(l => [l.item_code, l]));
    expect(byCode['RATE-A']).toMatchObject({ qty: 20, rate: 73.4973, gst_pct: 5 });
    expect(byCode['RATE-B']).toMatchObject({ qty: 7, rate: 157.142857, gst_pct: 18 });
    // A line added by hand has no rate, rather than someone else's.
    expect(byCode['RATE-NEW']).toMatchObject({ rate: null, gst_pct: null });
  });

  test('importing the file again takes the new rates', async () => {
    const no = `RT-${uid()}`;
    const poId = await importPO(LINES, no);
    expect(await importPO([{ ...LINES[0], rate: 80 }], no)).toBe(poId);
    expect(await stored(poId)).toEqual([{ item_code: 'RATE-A', qty: 20, rate: 80, gst_pct: 5 }]);
  });
});

describe('ROMS never displays them', () => {
  test('not in what the PO page, the lists or the history get', async () => {
    const poId = await importPO();
    await A(request(app).patch(`/api/marketplace-pos/${poId}`)).send({ po_date: '2026-12-26', city: 'Pune', lines: LINES });
    const detail = await A(request(app).get(`/api/marketplace-pos/${poId}`));
    expect(detail.body.lines).toHaveLength(2);
    for (const l of detail.body.lines) expect(Object.keys(l).filter(k => MONEY.test(k))).toEqual([]);

    for (const path of [`/api/marketplace-pos?po_id=${poId}`, `/api/order-summary?po_id=${poId}`]) {
      const res = await A(request(app).get(path));
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/"(rate|gst_pct)"|73\.4973|157\.14/);
    }

    const { rows } = await db.execute({ sql: 'SELECT * FROM audit_logs WHERE entity_ref = ?', args: [poId] });
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows.map(r => ({ ...r })))).not.toMatch(/gst|73\.4973|157\.14/i);
  });
});
