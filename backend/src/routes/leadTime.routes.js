const router = require('express').Router();
const auth = require('../middleware/auth');
const { requirePage } = require('../middleware/rbac');
const c = require('../controllers/leadTime.controller');

// Read-only report: no write endpoints, so every route is view-access only.
const canView = requirePage('lead_time', 'view');

router.get('/',                  auth, canView, c.list);
router.get('/counts-by-vendor',  auth, canView, c.countsByVendor);

module.exports = router;
