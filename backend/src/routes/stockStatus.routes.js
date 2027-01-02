const router = require('express').Router();
const auth = require('../middleware/auth');
const { requirePage } = require('../middleware/rbac');
const { barcodeStationGate } = require('../middleware/barcodeStationGate');
const c = require('../controllers/stockStatus.controller');

// Stocks -> Stock Status (114). The page belongs to whoever sees Procurement
// Status -- the client's choice, so no new page key -- and it is read-only.
// Its settings (which raw product an article counts as, the minimums) are on
// Admin -> Purchase Config -> Stock Setup: /api/configurations/stock-setup.
const canView = requirePage('procurement', 'view');

// In Hand is the last count's stock, so it pauses with the Barcode Station. The
// In Transit tabs read lots and outbound POs, and stay.
router.get('/in-hand',                     auth, canView, barcodeStationGate, c.inHand);
router.get('/in-transit/stitching',        auth, canView, c.inTransitStitching);
router.get('/in-transit/purchase-orders',  auth, canView, c.inTransitPurchaseOrders);

module.exports = router;
