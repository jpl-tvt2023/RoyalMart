const request = require('supertest');
const app = require('../app');
const { db } = require('./helpers/db');
const { PAGES, LEVELS, MSG } = require('../src/services/permissions');

// User access (111): roles as data, page permissions (See / Edit), live
// access in auth.js, deactivation, the last-admin guard. Every user and role
// made here is removed in afterAll, so the other suites see the seed only.

let adminToken;
let n = 0;
const uid = () => `${Date.now().toString(36)}${n++}`;
const PASSWORD = 'Access#Test2026x';
const asAdmin = (r) => r.set('Authorization', `Bearer ${adminToken}`);
const as = (token) => (r) => r.set('Authorization', `Bearer ${token}`);

const madeUsers = [];
const madeRoles = [];

async function login(username, password = PASSWORD) {
  return request(app).post('/api/auth/login').send({ username, password });
}

async function makeUser(roles, name = 'Access Test') {
  const username = `acc${uid()}`;
  const res = await asAdmin(request(app).post('/api/users')).send({ name, username, password: PASSWORD, roles });
  expect(res.status).toBe(201);
  madeUsers.push(res.body.id);
  const signedIn = await login(username);
  expect(signedIn.status).toBe(200);
  return { ...res.body, token: signedIn.body.accessToken, cookie: signedIn.headers['set-cookie'] };
}

async function makeRole(name, pages) {
  const res = await asAdmin(request(app).post('/api/roles')).send({ name, description: 'made by access.test' });
  expect(res.status).toBe(201);
  madeRoles.push(res.body.id);
  if (pages) {
    const set = await asAdmin(request(app).put(`/api/roles/${res.body.id}/permissions`)).send({ pages });
    expect(set.status).toBe(200);
    return set.body;
  }
  return res.body;
}

async function openPo() {
  const res = await asAdmin(request(app).post('/api/marketplace-pos')).send({
    vendor: 'Zepto', vendor_po_id: `ACC-${uid()}`, po_date: '2026-12-01', city: 'Delhi',
    lines: [{ line_no: 1, item_code: 'ITEM-1', qty: 2 }],
  });
  expect(res.status).toBe(201);
  return res.body.po_id;
}

beforeAll(async () => {
  adminToken = (await login('admin', 'RoyalMart#Admin24')).body.accessToken;
  await db.execute({ sql: "INSERT OR IGNORE INTO vendors (name, is_active, has_parser) VALUES ('Zepto', 1, 1)", args: [] });
});

afterAll(async () => {
  for (const id of madeUsers) {
    await db.execute({ sql: 'UPDATE marketplace_pos SET office_poc = NULL WHERE office_poc = ?', args: [id] });
    await db.execute({ sql: 'DELETE FROM users WHERE id = ?', args: [id] }).catch(() => {});
  }
  for (const id of madeRoles) {
    const { rows } = await db.execute({ sql: 'SELECT name FROM roles WHERE id = ?', args: [id] });
    if (!rows.length) continue;
    await db.execute({ sql: 'DELETE FROM user_roles WHERE role = ?', args: [rows[0].name] });
    await db.execute({ sql: 'DELETE FROM role_permissions WHERE role = ?', args: [rows[0].name] });
    await db.execute({ sql: 'DELETE FROM roles WHERE id = ?', args: [id] });
  }
});

describe('the catalog (mirrored in frontend utils/permissions.js)', () => {
  test('page keys, groups and levels', () => {
    expect(LEVELS).toEqual(['view', 'edit']);
    expect(PAGES.map((p) => [p.key, p.group, p.levels.join('/')])).toEqual([
      ['purchase_orders', 'Inbound', 'view/edit'],
      ['order_summary', 'Inbound', 'view/edit'],
      ['builty', 'Inbound', 'view/edit'],
      ['grn', 'Inbound', 'view/edit'],
      ['rtv', 'Inbound', 'view/edit'],
      ['lead_time', 'Inbound', 'view'],
      ['balaji_builty', 'Inbound', 'view/edit'],
      ['procurement', 'Outbound', 'view/edit'],
      ['outbound_pos', 'Outbound', 'view/edit'],
      ['stitching', 'Outbound', 'view/edit'],
      ['stock', 'Stocks', 'view'],
      ['stock_value', 'Stocks', 'view'],
      ['products', 'Configurations', 'view/edit'],
      ['masters', 'Configurations', 'view/edit'],
      ['packaging', 'Configurations', 'view/edit'],
      ['outbound_vendors', 'Configurations', 'view/edit'],
      ['purchase_config', 'Admin', 'view/edit'],
    ]);
  });

  test('validator messages', () => {
    expect(MSG).toEqual({
      roleNameRequired: 'Role name is required',
      roleNameLength: 'Role name must be 2-40 characters',
      roleNameShape: 'Role name may use letters, numbers, spaces and _ & / -',
      descriptionLength: 'Description must be at most 200 characters',
      noRoles: 'Tick at least one role',
      unknownPage: 'Unknown page',
      badLevel: 'That page has no such level',
    });
  });
});

describe('the seed is the access before 111', () => {
  // stock_value (past days, 2026-12-20) was Admin/Owner only before, so nobody holds it
  // until an Admin ticks it.
  test('Employee holds the top level of every page but Purchase Config and past days of stock, the tags nothing', async () => {
    const { rows } = await db.execute('SELECT role, page, level FROM role_permissions ORDER BY role, page');
    const employee = Object.fromEntries(rows.filter((r) => r.role === 'Employee').map((r) => [r.page, r.level]));
    const expected = Object.fromEntries(PAGES.filter((p) => !['purchase_config', 'stock_value'].includes(p.key))
      .map((p) => [p.key, p.levels[p.levels.length - 1]]));
    expect(employee).toEqual(expected);
    expect(rows.filter((r) => ['Office_POC', 'Warehouse_POC', 'Purchase_Head'].includes(r.role))).toEqual([]);
  });

  test('the six system roles exist with their kinds', async () => {
    const { rows } = await db.execute('SELECT name, kind FROM roles WHERE is_system = 1 ORDER BY sort_order');
    expect(rows.map((r) => `${r.name}:${r.kind}`)).toEqual([
      'Admin:admin', 'Owner:admin', 'Employee:access', 'Office_POC:tag', 'Warehouse_POC:tag', 'Purchase_Head:tag',
    ]);
  });

  test('an Employee reaches every page it did, but not Purchase Config or the PIN', async () => {
    const emp = await makeUser(['Employee']);
    const me = await as(emp.token)(request(app).get('/api/auth/me'));
    expect(me.status).toBe(200);
    expect(me.body.isAdmin).toBe(false);
    expect(me.body.pages).toMatchObject({ order_summary: 'edit', stock: 'view', lead_time: 'view' });
    expect(me.body.pages.purchase_config).toBeUndefined();
    expect(me.body.pages.stock_value).toBeUndefined();

    const poId = await openPo();
    expect((await as(emp.token)(request(app).patch(`/api/order-summary/${poId}`)).send({ bill_no: `B${uid()}`, bill_date: '2026-12-02' })).status).toBe(200);
    expect((await as(emp.token)(request(app).get('/api/stock'))).status).toBe(200);
    expect((await as(emp.token)(request(app).get('/api/configurations/barcode-station'))).status).toBe(403);
    expect((await as(emp.token)(request(app).post('/api/configurations/companies')).send({ name: 'X' })).status).toBe(403);
    expect((await as(emp.token)(request(app).get('/api/stock').query({ date: '2026-01-01' }))).status).toBe(403);
  });

  test('a user holding only a tag reaches the lookups but no page', async () => {
    const tagOnly = await makeUser(['Office_POC']);
    expect((await as(tagOnly.token)(request(app).get('/api/configurations/vendors'))).status).toBe(200);
    expect((await as(tagOnly.token)(request(app).get('/api/users/lite'))).status).toBe(200);
    const denied = await as(tagOnly.token)(request(app).get('/api/marketplace-pos'));
    expect(denied.status).toBe(403);
    expect(denied.body.message).toBe("You don't have view access to Purchase Orders");
  });
});

describe('a custom role', () => {
  let role;
  let user;
  let poId;

  beforeAll(async () => {
    role = await makeRole(`GRN Desk ${uid()}`, { grn: 'view' });
    user = await makeUser([role.name]);
    poId = await openPo();
  });

  test('See opens the page reads only', async () => {
    const u = as(user.token);
    expect((await u(request(app).get('/api/order-summary'))).status).toBe(200);
    expect((await u(request(app).get('/api/order-summary/grn-expiry-count'))).status).not.toBe(403); // past the gate
    expect((await u(request(app).get('/api/rtv'))).status).toBe(403);
    const patch = await u(request(app).patch(`/api/order-summary/${poId}`)).send({ note: 'from GRN' });
    expect(patch.status).toBe(403);
    expect(patch.body.message).toBe("You don't have edit access to Order Summary or Builty or GRN");
  });

  test('Edit applies at once, without a new sign-in, and only to GRN fields', async () => {
    const set = await asAdmin(request(app).put(`/api/roles/${role.id}/permissions`)).send({ pages: { grn: 'edit' } });
    expect(set.status).toBe(200);
    const u = as(user.token);
    expect((await u(request(app).patch(`/api/order-summary/${poId}`)).send({ note: 'from GRN' })).status).toBe(200);
    const bill = await u(request(app).patch(`/api/order-summary/${poId}`)).send({ bill_no: 'B1', bill_date: '2026-12-02' });
    expect(bill.status).toBe(403);
    expect(bill.body.message).toBe("You don't have edit access to Builty (bill_no)");
    const bulk = await u(request(app).patch('/api/order-summary/bulk')).send({ po_ids: [poId], office_poc: null });
    expect(bulk.status).toBe(403);
  });

  test('the history of its pages is readable, users and roles are not', async () => {
    const u = as(user.token);
    expect((await u(request(app).get('/api/audit-logs')).query({ entity_type: 'marketplace_po', entity_id: poId })).status).toBe(200);
    expect((await u(request(app).get('/api/audit-logs')).query({ entity_type: 'user', entity_id: user.id })).status).toBe(403);
    expect((await u(request(app).get('/api/audit-logs')).query({ entity_type: 'rtv_return', entity_id: 1 })).status).toBe(403);
  });

  test('the matrix is validated', async () => {
    const put = (id, pages) => asAdmin(request(app).put(`/api/roles/${id}/permissions`)).send({ pages });
    expect((await put(role.id, { nope: 'view' })).body.message).toBe('Unknown page: nope');
    expect((await put(role.id, { lead_time: 'edit' })).body.message).toBe('That page has no such level: Lead Time Report — edit');
    const { rows } = await db.execute("SELECT id FROM roles WHERE name = 'Admin'");
    const admin = await put(rows[0].id, { grn: 'view' });
    expect(admin.status).toBe(400);
    expect(admin.body.message).toBe('Admin always has every page and cannot be changed');
  });

  test('names are checked and unique ignoring case', async () => {
    const post = (name) => asAdmin(request(app).post('/api/roles')).send({ name });
    expect((await post('')).body.message).toBe('Role name is required');
    expect((await post('x')).body.message).toBe('Role name must be 2-40 characters');
    expect((await post('bad*name')).body.message).toBe('Role name may use letters, numbers, spaces and _ & / -');
    const dup = await post(role.name.toUpperCase());
    expect(dup.status).toBe(409);
  });

  test('a rename keeps its users and pages', async () => {
    const renamed = `GRN Team ${uid()}`;
    const res = await asAdmin(request(app).patch(`/api/roles/${role.id}`)).send({ name: renamed });
    expect(res.status).toBe(200);
    expect(res.body.pages).toEqual({ grn: 'edit' });
    expect(res.body.user_count).toBe(1);
    const me = await as(user.token)(request(app).get('/api/auth/me'));
    expect(me.body.roles).toEqual([renamed]);
    expect(me.body.pages).toEqual({ grn: 'edit' });
    role = res.body;
  });

  test('a held role cannot be deleted, a system role never, a free one can', async () => {
    const held = await asAdmin(request(app).delete(`/api/roles/${role.id}`));
    expect(held.status).toBe(409);
    const { rows } = await db.execute("SELECT id FROM roles WHERE name = 'Employee'");
    expect((await asAdmin(request(app).delete(`/api/roles/${rows[0].id}`))).status).toBe(400);
    expect((await asAdmin(request(app).patch(`/api/roles/${rows[0].id}`)).send({ name: 'Staff' })).status).toBe(400);
    const free = await makeRole(`Spare ${uid()}`);
    expect((await asAdmin(request(app).delete(`/api/roles/${free.id}`))).status).toBe(200);
  });

  test('roles and permissions are Admin/Owner only', async () => {
    expect((await as(user.token)(request(app).get('/api/roles'))).status).toBe(403);
    expect((await as(user.token)(request(app).get('/api/users'))).status).toBe(403);
  });
});

describe('deactivation', () => {
  test('signs the user out at once, refuses sign-in and refresh, drops them from pickers', async () => {
    const poc = await makeUser(['Employee', 'Office_POC'], 'Deactivated Poc');
    const poId = await openPo();
    expect((await asAdmin(request(app).patch(`/api/order-summary/${poId}`)).send({ office_poc: poc.id })).status).toBe(200);

    const off = await asAdmin(request(app).post(`/api/users/${poc.id}/deactivate`));
    expect(off.status).toBe(200);
    expect(off.body.is_active).toBe(false);

    const after = await as(poc.token)(request(app).get('/api/order-summary'));
    expect(after.status).toBe(401);
    expect(after.body.code).toBe('SESSION_ENDED');
    const again = await login(poc.username);
    expect(again.status).toBe(401);
    expect(again.body.message).toBe('This account is deactivated. Ask an Admin to reactivate it.');
    const refresh = await request(app).post('/api/auth/refresh').set('Cookie', poc.cookie);
    expect(refresh.status).toBe(401);

    const lite = await asAdmin(request(app).get('/api/users/lite')).query({ role: 'Office_POC' });
    expect(lite.body.map((u) => u.id)).not.toContain(poc.id);

    // Kept on the PO it was already on -- a re-save is fine -- but not newly assignable.
    expect((await asAdmin(request(app).patch(`/api/order-summary/${poId}`)).send({ office_poc: poc.id, note: 'resave' })).status).toBe(200);
    const other = await openPo();
    const assign = await asAdmin(request(app).patch(`/api/order-summary/${other}`)).send({ office_poc: poc.id });
    expect(assign.status).toBe(400);
    expect(assign.body.message).toBe('That user is deactivated and cannot be assigned');

    expect((await asAdmin(request(app).post(`/api/users/${poc.id}/reactivate`))).body.is_active).toBe(true);
    expect((await login(poc.username)).status).toBe(200);
  });

  test('an Admin password reset ends the refresh cookie', async () => {
    const u = await makeUser(['Employee']);
    expect((await request(app).post('/api/auth/refresh').set('Cookie', u.cookie)).status).toBe(200);
    const reset = await asAdmin(request(app).post(`/api/users/${u.id}/reset-password`)).send({ newPassword: 'Reset#Access2026y' });
    expect(reset.status).toBe(200);
    expect((await request(app).post('/api/auth/refresh').set('Cookie', u.cookie)).status).toBe(401);
  });

  test('system users and yourself cannot be deactivated', async () => {
    const { rows } = await db.execute("SELECT id FROM users WHERE username = 'tally-sync'");
    const sys = await asAdmin(request(app).post(`/api/users/${rows[0].id}/deactivate`));
    expect(sys.status).toBe(400);
    expect(sys.body.message).toBe('tally-sync is a system account and cannot be deactivated');
    const me = await asAdmin(request(app).get('/api/auth/me'));
    expect((await asAdmin(request(app).post(`/api/users/${me.body.id}/deactivate`))).status).toBe(400);
  });
});

// A caller is an active Admin themselves, so the guard bites when the last
// one demotes themselves (deactivating or deleting yourself is refused anyway).
describe('the last active Admin or Owner', () => {
  test('cannot drop their own admin role', async () => {
    const { rows } = await db.execute("SELECT id, username FROM users WHERE username IN ('admin', 'keshav', 'owner')");
    const byName = Object.fromEntries(rows.map((r) => [r.username, Number(r.id)]));
    try {
      await db.execute({ sql: 'UPDATE users SET is_active = 0 WHERE id IN (?, ?)', args: [byName.keshav, byName.owner] });
      const put = (roles) => asAdmin(request(app).put(`/api/users/${byName.admin}`)).send({ roles });
      const demote = await put(['Employee']);
      expect(demote.status).toBe(409);
      expect(demote.body.message).toBe('At least one active Admin or Owner must remain');
      expect((await put(['Owner'])).status).toBe(200); // still admin-level
      expect((await put(['Admin'])).status).toBe(200);
    } finally {
      await db.execute({ sql: 'UPDATE users SET is_active = 1 WHERE id IN (?, ?)', args: [byName.keshav, byName.owner] });
      await db.execute({ sql: 'DELETE FROM user_roles WHERE user_id = ?', args: [byName.admin] });
      await db.execute({ sql: "INSERT INTO user_roles (user_id, role) VALUES (?, 'Admin')", args: [byName.admin] });
    }
  });
});
