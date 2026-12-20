const router = require('express').Router();
const auth = require('../middleware/auth');
const { requirePage, signedIn } = require('../middleware/rbac');
const c = require('../controllers/packagingRawMaterials.controller');

const allAuth = signedIn; // a lookup: Outbound Vendors and SKU Products read the articles
const canWrite = requirePage('packaging', 'edit');

router.get('/',            auth, allAuth,  c.list);
router.post('/bulk',       auth, canWrite, c.bulkUpsert);
router.post('/bulk-delete', auth, canWrite, c.bulkDelete);
// Stock Status's Link articles review (114) -- literal path, before /:id.
router.patch('/raw-links', auth, canWrite, c.rawLinks);
router.post('/',           auth, canWrite, c.create);
router.put('/:id',         auth, canWrite, c.update);
router.delete('/:id',      auth, canWrite, c.remove);

module.exports = router;
