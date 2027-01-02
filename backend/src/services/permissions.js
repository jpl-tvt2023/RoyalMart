const db = require('../config/db');

// PAGE PERMISSIONS (111, client 2026-12-19). MIRRORED in the frontend's
// utils/permissions.js -- PAGES (keys, groups, levels), LEVELS, the locked
// rows and every validator message. Both test suites pin the same values
// (tests/access.test.js, utils/__tests__/permissions.test.js).
//
// The CATALOG is code -- each key guards routes (requirePage in
// middleware/rbac.js). Who holds a key is data: role_permissions, set by an
// Admin or Owner on Admin -> Roles & permissions.
//
// Admin and Owner (roles.kind = 'admin') hold every page at edit, always, and
// are the only ones who reach the LOCKED rows -- Users, Roles & permissions,
// Stock Rates and the rupees on the Stock page -- which are not in the catalog, so
// no role can be given the power to promote itself and rupees stay with them.

const LEVELS = ['view', 'edit'];
const ADMIN_KIND = 'admin';
const ACCESS_KIND = 'access';
const TAG_KIND = 'tag';

// In NAV order. `levels` is what the page offers: a read-only page has view only.
const PAGES = [
  { key: 'purchase_orders', group: 'Inbound', label: 'Purchase Orders', path: '/purchase-orders', levels: ['view', 'edit'], description: 'Marketplace POs: import, edit, delete and restore' },
  { key: 'order_summary', group: 'Inbound', label: 'Order Summary', path: '/order-summary', levels: ['view', 'edit'], description: 'Fulfilment: POCs, dispatch, courier, tracking, and every Order Summary field' },
  { key: 'builty', group: 'Inbound', label: 'Builty', path: '/builty', levels: ['view', 'edit'], description: 'Bill No, Bill Date and Party Name on each PO' },
  { key: 'grn', group: 'Inbound', label: 'GRN', path: '/grn', levels: ['view', 'edit'], description: 'Appointments, ASN, GRN status, quantities and discrepancies' },
  { key: 'rtv', group: 'Inbound', label: 'RTV', path: '/rtv', levels: ['view', 'edit'], description: 'Return to Vendor rows: status, CN, DN and note' },
  { key: 'lead_time', group: 'Inbound', label: 'Lead Time Report', path: '/lead-time-report', levels: ['view'], description: 'How long each PO took, stage by stage' },
  { key: 'balaji_builty', group: 'Inbound', label: 'Balaji Builty', path: '/balaji-builty', levels: ['view', 'edit'], description: 'The hand-kept Builty sheet' },
  { key: 'procurement', group: 'Outbound', label: 'Procurement Status', path: '/procurement', levels: ['view', 'edit'], description: 'What to order, and marking it ordered. Also what open POs need, and what is in transit, on the Stock page' },
  { key: 'outbound_pos', group: 'Outbound', label: 'Outbound Purchase Orders', path: '/outbound/purchase-orders', levels: ['view', 'edit'], description: 'POs to our suppliers, their lines, receipts and bills' },
  { key: 'stitching', group: 'Outbound', label: 'Stitching', path: '/outbound/stitching', levels: ['view', 'edit'], description: 'Lots at each stage: challans, close, reopen, write-off and bills' },
  { key: 'stock', group: 'Stocks', label: 'Stock', path: '/stock', levels: ['view'], description: 'Stickered stock today, per article and floor' },
  { key: 'stock_value', group: 'Stocks', label: 'Stock on past days', path: '/stock', levels: ['view'], description: 'The Stock page, today or on any past count day — no rupees (those stay with Admin and Owner)' },
  { key: 'products', group: 'Configurations', label: 'SKU Products', path: '/products', levels: ['view', 'edit'], description: 'SKUs, raw products and vendor codes' },
  { key: 'masters', group: 'Configurations', label: 'Cities, Vendors & Masters', path: '/configurations', levels: ['view', 'edit'], description: 'Cities, marketplace vendors, couriers and categories' },
  { key: 'packaging', group: 'Configurations', label: 'Packaging Items', path: '/packaging-items', levels: ['view', 'edit'], description: 'The onboarded packaging and raw-material articles' },
  { key: 'outbound_vendors', group: 'Configurations', label: 'Outbound Vendors', path: '/outbound/vendors', levels: ['view', 'edit'], description: 'Our suppliers and the articles each one sells' },
  { key: 'purchase_config', group: 'Admin', label: 'Purchase Config', path: '/admin/purchase-config', levels: ['view', 'edit'], description: 'Companies, outbound products, prefixes, parties, warehouses and floors (not the Barcode Station PIN)' },
];

// Shown on the matrix as greyed, ticked and locked: Admin and Owner only.
const LOCKED_ROWS = [
  { key: 'users', group: 'Admin', label: 'User Management' },
  { key: 'roles', group: 'Admin', label: 'Roles & permissions' },
  { key: 'stock_rates', group: 'Stocks', label: 'Stock Rates' },
  { key: 'stock_rupees', group: 'Stocks', label: 'Rupees on Stock (rates, values, totals)' },
  { key: 'barcode_station_settings', group: 'Admin', label: 'Barcode Station settings (PIN)' },
];

const PAGE_BY_KEY = new Map(PAGES.map((p) => [p.key, p]));
const rank = (level) => LEVELS.indexOf(level); // -1 none, 0 view, 1 edit

// --- validators (messages mirrored verbatim on the client) -----------------

const ROLE_NAME_MAX = 40;
const ROLE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _&/-]*$/;
const DESCRIPTION_MAX = 200;
const MSG = {
  roleNameRequired: 'Role name is required',
  roleNameLength: `Role name must be 2-${ROLE_NAME_MAX} characters`,
  roleNameShape: 'Role name may use letters, numbers, spaces and _ & / -',
  descriptionLength: `Description must be at most ${DESCRIPTION_MAX} characters`,
  noRoles: 'Tick at least one role',
  unknownPage: 'Unknown page',
  badLevel: 'That page has no such level',
};

function roleNameError(name) {
  const s = String(name ?? '').trim();
  if (!s) return MSG.roleNameRequired;
  if (s.length < 2 || s.length > ROLE_NAME_MAX) return MSG.roleNameLength;
  if (!ROLE_NAME_RE.test(s)) return MSG.roleNameShape;
  return null;
}

function descriptionError(description) {
  if (description != null && String(description).trim().length > DESCRIPTION_MAX) return MSG.descriptionLength;
  return null;
}

// { key: level } -> error string or null. Levels must be ones the page offers.
function matrixError(pages) {
  if (!pages || typeof pages !== 'object' || Array.isArray(pages)) return 'Send pages: { key: "view" | "edit" }';
  for (const [key, level] of Object.entries(pages)) {
    const page = PAGE_BY_KEY.get(key);
    if (!page) return `${MSG.unknownPage}: ${key}`;
    if (level == null || level === '') continue; // none
    if (!page.levels.includes(level)) return `${MSG.badLevel}: ${page.label} — ${level}`;
  }
  return null;
}

// Normalised { key: level } in catalog order, dropping "none".
function normMatrix(pages) {
  const out = {};
  for (const p of PAGES) {
    const level = pages?.[p.key];
    if (level && p.levels.includes(level)) out[p.key] = level;
  }
  return out;
}

// roles: names the user is to hold. known: Map(name -> role row). Error or
// null. A user holding only tags is allowed (as before 111) -- they see the
// Dashboard and whatever pages the tags were given. The Users form warns.
function userRolesError(roles, known) {
  if (!Array.isArray(roles) || roles.length === 0) return MSG.noRoles;
  const bad = roles.find((r) => !known.has(r));
  if (bad) return `Invalid role: ${bad}`;
  return null;
}

// --- live access -------------------------------------------------------------

// A per-process cache, because auth.js asks on every request. Writes in this
// process clear it at once; another lambda sees a change within CACHE_MS.
const CACHE_MS = 15 * 1000;
const cache = new Map(); // userId -> { at, access }
const clearAccessCache = () => cache.clear();

function emptyAccess() {
  return { exists: false, active: false, roles: [], isAdmin: false, pages: {} };
}

async function loadAccess(client, userId) {
  const { rows: users } = await client.execute({
    sql: 'SELECT id, username, name, is_active FROM users WHERE id = ?',
    args: [Number(userId)],
  });
  if (!users.length) return emptyAccess();
  const { rows } = await client.execute({
    sql: `SELECT ur.role, r.kind, rp.page, rp.level
            FROM user_roles ur
            LEFT JOIN roles r ON r.name = ur.role
            LEFT JOIN role_permissions rp ON rp.role = ur.role
           WHERE ur.user_id = ?`,
    args: [Number(userId)],
  });
  const roles = [...new Set(rows.map((r) => r.role))].sort();
  const isAdmin = rows.some((r) => r.kind === ADMIN_KIND);
  const pages = {};
  if (isAdmin) {
    for (const p of PAGES) pages[p.key] = p.levels[p.levels.length - 1];
  } else {
    for (const r of rows) {
      const page = PAGE_BY_KEY.get(r.page);
      if (!page || !page.levels.includes(r.level)) continue;
      if (rank(r.level) > rank(pages[r.page])) pages[r.page] = r.level;
    }
  }
  const u = users[0];
  return {
    exists: true,
    active: Boolean(u.is_active),
    id: Number(u.id),
    username: u.username,
    name: u.name,
    roles,
    isAdmin,
    pages: normMatrix(pages),
  };
}

async function accessOf(userId, { fresh = false } = {}) {
  const key = Number(userId);
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.access;
  const access = await loadAccess(db, key);
  cache.set(key, { at: Date.now(), access });
  return access;
}

// Does this req.user hold `level` on any of `keys`?
function holds(user, keys, level = 'view') {
  if (!user) return false;
  if (user.isAdmin) return true;
  const list = Array.isArray(keys) ? keys : [keys];
  return list.some((k) => rank(user.pages?.[k]) >= rank(level));
}

function deniedMessage(keys, level) {
  const list = Array.isArray(keys) ? keys : [keys];
  const labels = list.map((k) => PAGE_BY_KEY.get(k)?.label || k);
  return `You don't have ${level} access to ${labels.join(' or ')}`;
}

// Audit history: which pages may read each entity type's history. Types
// missing here need only a login. ADMIN = Admin/Owner only.
const ADMIN = 'ADMIN';
const HISTORY_PAGES = {
  user: ADMIN,
  role: ADMIN,
  barcode_station: ADMIN,
  label_batch: ADMIN,
  stock_rate: ADMIN,
  stock_rates: ADMIN,
  marketplace_po: ['purchase_orders', 'order_summary', 'builty', 'grn', 'rtv'],
  rtv_return: ['rtv'],
  balaji_builty: ['balaji_builty'],
  outbound_po: ['outbound_pos', 'stitching'],
  outbound_po_line: ['outbound_pos', 'stitching'],
  stitching_entry: ['stitching'],
  procurement_batch: ['procurement'],
  procurement_packaging_batch: ['procurement'],
  procurement_barcode_batch: ['procurement'],
  product: ['products'],
  raw_product: ['products'],
  product_vendor_code: ['products'],
  // + purchase_config: Purchase Config -> Stock Setup (114) links articles to
  // raw products and sets their minimums, with a History button on each row.
  packaging_raw_material: ['packaging', 'purchase_config'],
  outbound_vendor: ['outbound_vendors'],
  city: ['masters'],
  vendor: ['masters'],
  courier: ['masters'],
  category: ['masters'],
  company: ['purchase_config'],
  outbound_product: ['purchase_config'],
  stitching_prefix: ['purchase_config'],
  stitching_party: ['purchase_config'],
  warehouse: ['purchase_config'],
  floor: ['purchase_config'],
  stock_count: ['stock'],
};

function canReadHistory(user, entityType) {
  const rule = HISTORY_PAGES[entityType];
  if (!rule) return true;
  if (rule === ADMIN) return Boolean(user?.isAdmin);
  return holds(user, rule, 'view');
}

module.exports = {
  LEVELS, PAGES, LOCKED_ROWS, PAGE_BY_KEY, ADMIN_KIND, ACCESS_KIND, TAG_KIND,
  ROLE_NAME_MAX, DESCRIPTION_MAX, MSG,
  roleNameError, descriptionError, matrixError, normMatrix, userRolesError,
  accessOf, loadAccess, clearAccessCache, holds, deniedMessage, canReadHistory, HISTORY_PAGES,
};
