// PAGE PERMISSIONS (111). MIRRORED from backend/src/services/permissions.js --
// the page keys, groups and levels, and the validator messages, verbatim.
// utils/__tests__/permissions.test.js pins the same values the backend's
// tests/access.test.js does. The catalog's labels and descriptions come from
// the API (GET /api/roles); the client needs the keys to gate routes, the
// menu and the write buttons.
//
// The server is the check that counts: a hidden button is a courtesy.

export const LEVELS = ['view', 'edit'];
export const LEVEL_LABEL = { view: 'See', edit: 'Edit' };

export const PAGE = {
  PURCHASE_ORDERS: 'purchase_orders',
  ORDER_SUMMARY: 'order_summary',
  BUILTY: 'builty',
  GRN: 'grn',
  RTV: 'rtv',
  LEAD_TIME: 'lead_time',
  BALAJI_BUILTY: 'balaji_builty',
  PROCUREMENT: 'procurement',
  OUTBOUND_POS: 'outbound_pos',
  STITCHING: 'stitching',
  STOCK: 'stock',
  STOCK_VALUE: 'stock_value',
  PRODUCTS: 'products',
  MASTERS: 'masters',
  PACKAGING: 'packaging',
  OUTBOUND_VENDORS: 'outbound_vendors',
  PURCHASE_CONFIG: 'purchase_config',
};

// key -> [group, levels], in NAV order.
export const PAGE_LEVELS = {
  purchase_orders: ['Inbound', ['view', 'edit']],
  order_summary: ['Inbound', ['view', 'edit']],
  builty: ['Inbound', ['view', 'edit']],
  grn: ['Inbound', ['view', 'edit']],
  rtv: ['Inbound', ['view', 'edit']],
  lead_time: ['Inbound', ['view']],
  balaji_builty: ['Inbound', ['view', 'edit']],
  procurement: ['Outbound', ['view', 'edit']],
  outbound_pos: ['Outbound', ['view', 'edit']],
  stitching: ['Outbound', ['view', 'edit']],
  stock: ['Stocks', ['view']],
  stock_value: ['Stocks', ['view']],
  products: ['Configurations', ['view', 'edit']],
  masters: ['Configurations', ['view', 'edit']],
  packaging: ['Configurations', ['view', 'edit']],
  outbound_vendors: ['Configurations', ['view', 'edit']],
  purchase_config: ['Admin', ['view', 'edit']],
};

export const ADMIN_KIND = 'admin';
export const ACCESS_KIND = 'access';
export const TAG_KIND = 'tag';

export const ROLE_NAME_MAX = 40;
const ROLE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _&/-]*$/;
export const DESCRIPTION_MAX = 200;
export const MSG = {
  roleNameRequired: 'Role name is required',
  roleNameLength: `Role name must be 2-${ROLE_NAME_MAX} characters`,
  roleNameShape: 'Role name may use letters, numbers, spaces and _ & / -',
  descriptionLength: `Description must be at most ${DESCRIPTION_MAX} characters`,
  noRoles: 'Tick at least one role',
  unknownPage: 'Unknown page',
  badLevel: 'That page has no such level',
};

export function roleNameError(name) {
  const s = String(name ?? '').trim();
  if (!s) return MSG.roleNameRequired;
  if (s.length < 2 || s.length > ROLE_NAME_MAX) return MSG.roleNameLength;
  if (!ROLE_NAME_RE.test(s)) return MSG.roleNameShape;
  return null;
}

export function descriptionError(description) {
  if (description != null && String(description).trim().length > DESCRIPTION_MAX) return MSG.descriptionLength;
  return null;
}

const rank = (level) => LEVELS.indexOf(level); // -1 none, 0 view, 1 edit

// Does `user` (as AuthContext holds it) have `level` on any of `keys`?
// A user stored before 111 has no `pages` yet: until /auth/me answers, treat
// them as before (Admin/Owner everything, everyone else every non-Admin page
// -- not Purchase Config, and not Stock Value, which was Admin-only then)
// -- the server decides anyway.
const NOT_BEFORE_111 = [PAGE.PURCHASE_CONFIG, PAGE.STOCK_VALUE];

export function userCan(user, keys, level = 'view') {
  if (!user) return false;
  if (user.isAdmin || (user.roles || []).some((r) => r === 'Admin' || r === 'Owner')) return true;
  const list = Array.isArray(keys) ? keys : [keys];
  if (!user.pages) return list.some((k) => !NOT_BEFORE_111.includes(k));
  return list.some((k) => rank(user.pages[k]) >= rank(level));
}

// The top level a page offers -- what "Edit all" sets.
export const topLevel = (key) => {
  const levels = PAGE_LEVELS[key]?.[1] || [];
  return levels[levels.length - 1] || null;
};
