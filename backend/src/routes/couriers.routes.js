const router = require('express').Router();
const auth = require('../middleware/auth');
const { requirePage, signedIn } = require('../middleware/rbac');
const c = require('../controllers/couriers.controller');

const canView  = signedIn; // a lookup: Builty, GRN, Order Summary and RTV fill dropdowns from it
// Master data is editable by any logged-in user; every change is audited.
const canAdmin = requirePage('masters', 'edit');

router.get('/',       auth, canView,  c.list);
router.post('/',      auth, canAdmin, c.create);
router.patch('/:id',  auth, canAdmin, c.update);
router.delete('/:id', auth, canAdmin, c.remove);

module.exports = router;
