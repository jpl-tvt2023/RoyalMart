const router = require('express').Router();
const auth = require('../middleware/auth');
const c = require('../controllers/audit.controller');

// Any signed-in user may ask; the controller checks the entity type against
// the pages they hold (services/permissions.js#canReadHistory).
router.get('/', auth, c.getEntityHistory);

module.exports = router;
