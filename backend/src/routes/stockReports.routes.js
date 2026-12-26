const router = require('express').Router();
const auth = require('../middleware/auth');
const { allowRoles, requirePage, ADMIN_ROLES } = require('../middleware/rbac');
const c = require('../controllers/stockCount.controller');

// Stock from the daily counts (migrations 102, 103), in the portal. A portal
// login for everything -- the station's PIN token fails auth.js outright.
//
// Two pages (111, 2026-12-20). Current Stock: live stock per article and
// floor. Stock Value: stock per warehouse and article, live or on any past
// count day -- packs and quantity for anyone given the page, RUPEES (rates,
// values, totals) for Admin/Owner alone; the controller strips them for
// everyone else. Sticker keys stay Admin/Owner only. The per-day Counts,
// missed scans and the cross-check against dispatches were dropped at the
// client's request (2026-12-20).

const stock = requirePage('stock', 'view');
const stockValue = requirePage('stock_value', 'view');
const admins = allowRoles(...ADMIN_ROLES);

router.use(auth);

router.get('/summary', stock,      c.summary);
router.get('/value',   stockValue, c.stockValue);  // rupees only for Admin/Owner (109)
router.get('/keys',    admins,     c.stickerList); // the Current stock download

module.exports = router;
