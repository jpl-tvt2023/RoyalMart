const router = require('express').Router();
const auth = require('../middleware/auth');
const { requirePage } = require('../middleware/rbac');
const c = require('../controllers/stockStatus.controller');

// Stocks -> Stock Status (114). The page belongs to whoever sees Procurement
// Status -- the client's choice, so no new page key -- and setting a minimum
// is that page's edit. Linking articles to raw products is Packaging Items'
// edit, on /api/packaging-raw-materials/raw-links.
const canView = requirePage('procurement', 'view');
const canEdit = requirePage('procurement', 'edit');

router.get('/in-hand',    auth, canView, c.inHand);
router.get('/in-transit', auth, canView, c.inTransit);
router.patch('/minimum',  auth, canEdit, c.updateMinimum);

module.exports = router;
