const router = require('express').Router();
const auth = require('../middleware/auth');
const { allowRoles, ADMIN_ROLES } = require('../middleware/rbac');
const c = require('../controllers/roles.controller');

// Roles & permissions (111): Admin/Owner only, reads included -- no role can
// be given this screen, so none can promote itself.
router.use(auth, allowRoles(...ADMIN_ROLES));

router.get('/',                c.list);
router.post('/',               c.create);
router.put('/:id/permissions', c.setPermissions);
router.patch('/:id',           c.update);
router.delete('/:id',          c.remove);

module.exports = router;
