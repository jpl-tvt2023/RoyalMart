const router = require('express').Router();
const auth = require('../middleware/auth');
const { requirePage } = require('../middleware/rbac');
const c = require('../controllers/stockStatus.controller');

// The Stock page's In transit lists (114), for whoever sees Procurement Status --
// the client's choice, so no page key of their own -- and read-only. Which raw
// product an article counts as, and the minimums, are on Admin -> Purchase
// Config -> Stock Setup: /api/configurations/stock-setup.
const canView = requirePage('procurement', 'view');

router.get('/in-transit/stitching',        auth, canView, c.inTransitStitching);
router.get('/in-transit/purchase-orders',  auth, canView, c.inTransitPurchaseOrders);

module.exports = router;
