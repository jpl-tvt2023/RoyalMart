const express = require('express');
const auth = require('../middleware/auth');
const { requirePage } = require('../middleware/rbac');
const { MAX_UPLOAD_BYTES, TOO_BIG } = require('../services/billFiles.service');
const c = require('../controllers/billFiles.controller');

// Bills on outbound lots (migration 110). Same access posture as the Stitching
// page and outbound POs: every logged-in user can read and write, and every
// change is audited.
const router = express.Router();
// Bills sit on receipts (Outbound POs) and on challans (Stitching): either page will do.
const canView = requirePage(['outbound_pos', 'stitching'], 'view');
const canEdit = requirePage(['outbound_pos', 'stitching'], 'edit');

// The file is the request body -- not JSON, so the app's 256 KB JSON limit
// never applies to it.
const parseFile = express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES });
const rawFile = (req, res, next) => parseFile(req, res, (err) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ message: TOO_BIG });
  return next(err);
});

// 'file' and 'po' first: their paths are two or three segments too, and must
// not be read as a src.
router.get('/po/:poId/lots', auth, canView, c.poLots);
router.get('/po/:poId/files', auth, canView, c.poFiles);
router.get('/file/:fileId', auth, canView, c.download);
router.post('/file/:fileId/share', auth, canEdit, c.share);
router.delete('/file/:fileId', auth, canEdit, c.remove);
router.get('/:src/:id', auth, canView, c.list);
router.post('/:src/:id', auth, canEdit, rawFile, c.upload);

module.exports = router;
