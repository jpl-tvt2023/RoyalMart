const router = require('express').Router();
const multer = require('multer');
const auth = require('../middleware/auth');
const { requirePage, signedIn } = require('../middleware/rbac');
const c = require('../controllers/marketplacePO.controller');

// Accept PDF (most vendors) and Excel (Flipkart Minutes ships legacy binary
// .xls). Browsers report .xls inconsistently (often application/octet-stream),
// so gate on the extension as the primary signal.
const ACCEPTED_MIME = new Set([
  'application/pdf',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
]);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/\.(pdf|xls|xlsx)$/i.test(file.originalname) || ACCEPTED_MIME.has(file.mimetype)) cb(null, true);
    else cb(new Error('Only PDF or Excel (.xls/.xlsx) files are accepted'));
  },
});

const view = [auth, requirePage('purchase_orders', 'view')];
const edit = [auth, requirePage('purchase_orders', 'edit')];

router.post('/parse', ...edit, upload.single('file'), c.parsePreview);
router.get('/',       ...view, c.list);
// Static path must precede the /:poId param route so it isn't captured as a PO id.
router.get('/status-counts-by-vendor', ...view, c.statusCountsByVendor);
// A lookup: Builty and the PO import's party-name suggestions.
router.get('/party-names', auth, signedIn, c.partyNames);
router.get('/:poId',  ...view, c.getOne);
router.post('/',      ...edit, c.create);
router.patch('/:poId',...edit, c.update);
router.delete('/:poId',...edit, c.remove);
router.post('/:poId/restore',...edit, c.restore);

module.exports = router;
