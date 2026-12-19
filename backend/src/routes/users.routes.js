const router = require('express').Router();
const auth = require('../middleware/auth');
const { allowRoles, signedIn, ADMIN_ROLES } = require('../middleware/rbac');
const c = require('../controllers/users.controller');

const admins = allowRoles(...ADMIN_ROLES);

// A picker (id + name, active users only): POC, Checked By, Approved By.
router.get('/lite',      auth, signedIn, c.listLite);
router.get('/',          auth, admins, c.list);
router.post('/',         auth, admins, c.create);
router.put('/:id',       auth, admins, c.update);
router.delete('/:id',    auth, admins, c.remove);
router.post('/:id/deactivate',     auth, admins, c.deactivate);
router.post('/:id/reactivate',     auth, admins, c.reactivate);
router.post('/:id/reset-password', auth, admins, c.adminResetPassword);

module.exports = router;
