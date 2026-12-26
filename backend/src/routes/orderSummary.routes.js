const router = require('express').Router();
const auth = require('../middleware/auth');
const { requirePage, signedIn } = require('../middleware/rbac');
const c = require('../controllers/orderSummary.controller');

// Three pages read and write marketplace_pos through this API: Order Summary,
// Builty and GRN (111). A PATCH is checked again field by field in the
// controller (orderSummary.controller.js#fieldsError): Builty may write only
// its fields, GRN only its own, Order Summary every one.
const SHEETS = ['order_summary', 'builty', 'grn'];

router.get('/',                   auth, requirePage(SHEETS, 'view'),  c.list);
router.get('/counts-by-vendor',   auth, requirePage(SHEETS, 'view'),  c.countsByVendor);
router.get('/counts-by-poc',      auth, requirePage('order_summary', 'view'), c.countsByPoc);
router.get('/grn-appointments',   auth, requirePage('grn', 'view'),   c.grnAppointments);
router.get('/grn-appointment-counts', auth, requirePage('grn', 'view'), c.grnAppointmentCounts);
router.get('/grn-expiry-count',   auth, requirePage('grn', 'view'),   c.grnExpiryCount);
router.get('/poc-users',          auth, signedIn,  c.pocUsers);      // a picker
router.patch('/bulk',             auth, requirePage('order_summary', 'edit'), c.bulkUpdate);
router.patch('/:poId',            auth, requirePage(SHEETS, 'edit'),  c.updateOne);

module.exports = router;
