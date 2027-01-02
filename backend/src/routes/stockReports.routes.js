const router = require('express').Router();
const auth = require('../middleware/auth');
const { requirePage } = require('../middleware/rbac');
const c = require('../controllers/stock.controller');

// The Stock page: one list, in the portal. A portal login -- the station's PIN
// token fails auth.js outright. Any of the three pages it replaced opens it, and
// the controller gives each person only what theirs showed: past days (stock
// value), need against open POs (procurement), rupees (Admin/Owner alone).
router.get('/', auth, requirePage(['stock', 'stock_value', 'procurement'], 'view'), c.stock);

module.exports = router;
