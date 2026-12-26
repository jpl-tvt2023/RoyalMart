const router = require('express').Router();
const auth = require('../middleware/auth');
const { requirePage } = require('../middleware/rbac');
const c = require('../controllers/rawProducts.controller');

const allAuth = requirePage('products', 'view');
const canWrite = requirePage('products', 'edit');

router.get('/',            auth, allAuth,  c.list);
router.post('/bulk',       auth, canWrite, c.bulkUpsert);
router.post('/bulk-delete', auth, canWrite, c.bulkDelete);
router.post('/',           auth, canWrite, c.create);
router.put('/:id',         auth, canWrite, c.update);
router.delete('/:id',      auth, canWrite, c.remove);

module.exports = router;
