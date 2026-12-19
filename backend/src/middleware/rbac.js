const { holds, deniedMessage } = require('../services/permissions');

// The system roles (111 made the role set data: `roles` table, and Admins may
// add their own). These six are seeded and fixed, MIRRORED in the frontend's
// utils/roles.js.
//   Admin / Owner    -- every page, always, plus the locked Admin pages.
//   Employee         -- the pages set for it on Admin -> Roles & permissions
//                       (seeded to every non-Admin page, today's access).
//   Office_POC /      -- assignment-qualifier tags (who can be picked as a PO's
//   Warehouse_POC /     POC, Checked By or Approved By). No pages by default.
//   Purchase_Head
const ALL_ROLES = ['Admin', 'Owner', 'Employee', 'Office_POC', 'Warehouse_POC', 'Purchase_Head'];
const ADMIN_ROLES = ['Admin', 'Owner'];

// Role gate, for the Admin/Owner-only routes. Reads req.user.roles, which
// auth.js loads live. Always after `auth`.
const allowRoles = (...allowed) => (req, res, next) => {
  const userRoles = req.user?.roles || [];
  if (!userRoles.some(r => allowed.includes(r))) {
    return res.status(403).json({ message: 'Access denied' });
  }
  next();
};

// Page gate (111): the user must hold `level` ('view' | 'edit') on the page
// `keys` names -- or on any one of them, given a list. Admin and Owner always
// pass. Always after `auth`.
const requirePage = (keys, level = 'view') => (req, res, next) => {
  if (!holds(req.user, keys, level)) {
    return res.status(403).json({ message: deniedMessage(keys, level), code: 'NO_PAGE_ACCESS' });
  }
  next();
};

// Shared lookups (dropdown lists other pages need: vendors, cities, users
// lite...) are open to every active signed-in user -- `auth` already checked
// that. This names the choice at the route.
const signedIn = (req, res, next) => next();

module.exports = { allowRoles, requirePage, signedIn, ALL_ROLES, ADMIN_ROLES };
