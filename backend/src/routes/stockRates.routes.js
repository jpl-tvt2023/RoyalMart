const router = require('express').Router();
const auth = require('../middleware/auth');
const { allowRoles, ADMIN_ROLES } = require('../middleware/rbac');
const c = require('../controllers/stockRates.controller');

// The stock rate card (migration 109) -- Admin/Owner only, reads included:
// rupee figures are shown to nobody else.
router.use(auth, allowRoles(...ADMIN_ROLES));

router.get('/', c.list);
router.post('/bulk', c.bulkUpsert);          // literal path before /:articleId
router.get('/:articleId/history', c.history);
router.put('/:articleId', c.setOne);

module.exports = router;
