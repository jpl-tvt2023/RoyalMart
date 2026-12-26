const db = require('../config/db');
const { logAction } = require('../services/auditLog.service');
const files = require('../services/billFiles.service');
const {
  STAGES, stageLabel, holderCodeSql, incomingLabelSql, lotIncomingLabelSql,
} = require('../services/stitching.service');

const { fail } = files;

// Bills on outbound lots (migration 110). A lot is named the way the Stitching
// page names it: src 'receipt' (an outbound_po_line_receipts row) or 'entry'
// (a stitching_entries row, i.e. a challan line). Bills stay in ROMS.
//
// One bill may cover several lots of ONE KIND on ONE PO (client, 2026-12-19):
// a vendor's bill covers receipts, a party's job-work bill covers challan
// lines, never a mix. It is stored once (file_blobs) and has a row on each lot.
// A job-work bill covers only challans sent out of the SAME LOT (client,
// 2026-12-20): the challans nested under one lot on the Stitching page, which
// all name that lot's stage party as their sender. Receipts still share
// across the whole PO. The Stitching page's lot rows take no bills of their
// own -- a receipt's bill is added on the PO page, and an entry lot IS the
// challan that brought it, billed on its row under the lot it left.
//
// Anyone who may edit the Stitching page may add or remove a bill -- the same
// posture as the page itself -- and every change is audited on the lot.
// Removing is soft (deleted_at), kept for the record.

const SRCS = ['receipt', 'entry'];
const ALSO_MAX = 50;
const rowsOf = async (client, sql, args = []) => (await client.execute({ sql, args })).rows;
const padOrderNo = (id) => String(id).padStart(3, '0');
const marks = (n) => Array(n).fill('?').join(',');

function srcOf(value) {
  if (!SRCS.includes(value)) throw fail(400, `src must be one of ${SRCS.join(', ')}`);
  return value;
}
function idOf(value, what = 'id') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw fail(400, `${what} must be a positive whole number`);
  return n;
}

// The Incoming No as the Stitching page prints it (115): VM-41 on a receipt,
// PNL / VM-41 on a lot further down -- see holderCodeSql in stitching.service.js.
const RECEIPT_CODE_SQL = holderCodeSql('COALESCE(sp.stage, r.direct_stage)', 'sp.prefix', 'hp.inc_code');
const ORIGIN_CODE_SQL = holderCodeSql('COALESCE(osp.stage, orr.direct_stage)', 'osp.prefix', 'ohp.inc_code');
const RECEIPT_LABEL_SQL = incomingLabelSql(RECEIPT_CODE_SQL, 'r.incoming_no');
const ENTRY_LABEL_SQL = lotIncomingLabelSql({
  src: "'entry'",
  stage: 'e.stage',
  holderCode: holderCodeSql('e.stage', 'sp.prefix', 'hp.inc_code'),
  originCode: ORIGIN_CODE_SQL,
  originLabel: incomingLabelSql(ORIGIN_CODE_SQL, 'orr.incoming_no'),
});

// Every lot -- receipts and challan lines -- with its PO, the stage it arrived
// at and what a label needs. A challan's PO is its origin receipt's.
// parent_key is the lot a challan line left, as "receipt:<id>" or
// "entry:<id>" (069: exactly one parent is set), and NULL on a receipt.
// `gone` says why a lot takes no bill: deleted (with its line or PO), or a
// write-off, which is not a challan.
const LOTS = `
  SELECT 'receipt' AS src, r.id AS id, l.po_id AS po_id, NULL AS parent_key,
         COALESCE(sp.stage, r.direct_stage) AS stage, w.name AS warehouse_name,
         NULL AS challan_no, NULL AS challan_line_no, NULL AS party_name,
         ${RECEIPT_LABEL_SQL} AS incoming, r.bill_no AS bill_no,
         l.item_name AS item_name, l.variant AS variant, r.created_at AS created_at,
         CASE WHEN r.deleted_at IS NOT NULL OR l.deleted_at IS NOT NULL OR p.status = 'Deleted' THEN 'deleted' END AS gone
    FROM outbound_po_line_receipts r
    JOIN outbound_po_lines l ON l.id = r.line_id
    JOIN outbound_pos p ON p.id = l.po_id
    LEFT JOIN stitching_prefixes sp ON sp.id = r.incoming_prefix_id
    LEFT JOIN warehouses w ON w.id = COALESCE(sp.warehouse_id, r.warehouse_id)
    LEFT JOIN stitching_parties hp ON hp.name = r.stage_party_name COLLATE NOCASE
  UNION ALL
  SELECT 'entry', e.id, l.po_id,
         CASE WHEN e.parent_receipt_id IS NOT NULL THEN 'receipt:' || e.parent_receipt_id
              ELSE 'entry:' || e.parent_entry_id END,
         e.stage, w.name,
         e.challan_no, e.challan_line_no, e.party_name,
         ${ENTRY_LABEL_SQL}, NULL,
         l.item_name, l.variant, e.created_at,
         CASE WHEN e.deleted_at IS NOT NULL OR p.status = 'Deleted' THEN 'deleted'
              WHEN e.write_off_reason IS NOT NULL THEN 'write-off' END
    FROM stitching_entries e
    JOIN outbound_po_line_receipts orr ON orr.id = e.origin_receipt_id
    JOIN outbound_po_lines l ON l.id = orr.line_id
    JOIN outbound_pos p ON p.id = l.po_id
    LEFT JOIN stitching_prefixes sp ON sp.id = e.incoming_prefix_id
    LEFT JOIN warehouses w ON w.id = sp.warehouse_id
    LEFT JOIN stitching_parties hp ON hp.name = e.stage_party_name COLLATE NOCASE
    LEFT JOIN stitching_prefixes osp ON osp.id = orr.incoming_prefix_id
    LEFT JOIN stitching_parties ohp ON ohp.name = orr.stage_party_name COLLATE NOCASE`;

const article = (r) => `${r.item_name || ''}${r.variant ? ` — ${r.variant}` : ''}`;

// What a lot is called wherever a bill names it:
//   Receipt PRC12 · bill #B-7 · Socks
//   Challan CH-3 line 2 → Packing · Mahakali creation
function labelOf(r) {
  if (r.src === 'receipt') {
    return `Receipt ${r.incoming || `#${r.id}`}${r.bill_no ? ` · bill #${r.bill_no}` : ''}${r.item_name ? ` · ${article(r)}` : ''}`;
  }
  const line = Number(r.challan_line_no) > 1 ? ` line ${r.challan_line_no}` : '';
  return `Challan ${r.challan_no || `#${r.id}`}${line} → ${stageLabel(r.stage, r.warehouse_name)}${r.party_name ? ` · ${r.party_name}` : ''}`;
}

const lotOut = (r) => ({
  src: r.src,
  id: Number(r.id),
  po_id: Number(r.po_id),
  parent_key: r.parent_key ?? null,
  label: labelOf(r),
  stage: r.stage ?? null,
  stage_label: r.stage ? stageLabel(r.stage, r.warehouse_name) : null,
  challan_no: r.challan_no ?? null,
  challan_line_no: r.challan_line_no == null ? null : Number(r.challan_line_no),
  party_name: r.party_name ?? null,
  incoming: r.incoming || null,
  bill_no: r.bill_no ?? null,
  article: article(r) || null,
});

const kindWord = (src) => (src === 'receipt' ? 'receipt' : 'challan');

// The lot a bill goes on -- or a 404/409 saying why it can't take one.
async function lotOf(client, src, id) {
  const [r] = await rowsOf(client, `SELECT * FROM (${LOTS}) WHERE src = ? AND id = ?`, [src, id]);
  if (!r) throw fail(404, src === 'receipt' ? 'Receipt not found' : 'Challan not found');
  if (r.gone === 'write-off') throw fail(409, 'A write-off is not a challan, so it takes no bills');
  if (r.gone) throw fail(409, `This ${kindWord(src)} is deleted or withdrawn, so it takes no bills`);
  const lot = lotOut(r);
  return {
    ...lot,
    entityType: src === 'receipt' ? 'outbound_po_line' : 'stitching_entry',
    // A receipt's history lives on its PO line, a challan's on itself.
    entityId: src === 'receipt' ? null : lot.id,
    entityRef: lot.challan_no,
  };
}

// A receipt's audit row goes on its PO line, as every receipt change does.
async function withEntity(client, lot) {
  if (lot.src !== 'receipt' || lot.entityId) return lot;
  const [r] = await rowsOf(client, 'SELECT line_id FROM outbound_po_line_receipts WHERE id = ?', [lot.id]);
  return { ...lot, entityId: r ? Number(r.line_id) : null };
}

// Why a bill on `lot` may NOT also go on `other`, or null when it may: the same
// kind, on the same PO -- and for a challan, sent out of the same lot.
function whyNotShare(lot, other) {
  if (other.src !== lot.src) {
    return `A ${kindWord(lot.src)}'s bill can't go on a ${kindWord(other.src)} — receipts share bills with receipts, challans with challans`;
  }
  if (other.po_id !== lot.po_id) return `${other.label} is not on PO ${padOrderNo(lot.po_id)}`;
  if (lot.src === 'entry' && other.parent_key !== lot.parent_key) {
    return `${other.label} was sent out of a different lot — one job-work bill covers only challans sent out of the same lot`;
  }
  return null;
}

// The same, as a 409.
function canShare(lot, other) {
  const why = whyNotShare(lot, other);
  if (why) throw fail(409, why);
}

// The lot a bill was put on, for the sharing rule -- read even if that lot has
// since been deleted, since its bill may still be shared from another copy.
async function shareBaseOf(client, src, id) {
  const [r] = await rowsOf(client, `SELECT src, po_id, parent_key FROM (${LOTS}) WHERE src = ? AND id = ?`, [src, id]);
  return { src, po_id: r ? Number(r.po_id) : null, parent_key: r?.parent_key ?? null };
}

// ?for=entry:12 -- the lot whose "also covers" and "attach an existing bill"
// lists are asked for. Null when absent.
async function forLotOf(client, value) {
  if (value == null || value === '') return null;
  const [src, id] = String(value).split(':');
  return shareBaseOf(client, srcOf(src), idOf(id, 'for'));
}

// ?also=receipt:12,receipt:13 -- the other lots one upload also goes on,
// without the lot itself.
function alsoOf(value, self) {
  if (value == null || value === '') return [];
  const seen = new Set([`${self.src}:${self.id}`]);
  const out = [];
  for (const part of String(value).split(',')) {
    const [src, id] = part.trim().split(':');
    const key = `${srcOf(src)}:${idOf(id)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ src, id: Number(id) });
  }
  if (out.length > ALSO_MAX) throw fail(400, `Choose at most ${ALSO_MAX} lots at a time`);
  return out;
}

const pickedSize = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// Puts a stored blob on one lot, with its audit row. Returns the new file's id,
// or throws (409) why it can't go on.
async function attachBlob(tx, lot, blob, name, { userId, originalSize = null, sharedFrom = null }) {
  const [{ n }] = await rowsOf(tx, 'SELECT COUNT(*) AS n FROM outbound_bill_files WHERE src = ? AND ref_id = ? AND deleted_at IS NULL', [lot.src, lot.id]);
  if (Number(n) >= files.MAX_PER_ROW) throw fail(409, `${lot.label} already has ${files.MAX_PER_ROW} bills. Remove one first.`);
  const [dup] = await rowsOf(tx, `SELECT file_name FROM outbound_bill_files
                                   WHERE blob_id = ? AND src = ? AND ref_id = ? AND deleted_at IS NULL`, [blob.blobId, lot.src, lot.id]);
  if (dup) throw fail(409, `This file is already on ${lot.label}${dup.file_name !== name ? `, as “${dup.file_name}”` : ''}`);
  const r = await tx.execute({
    sql: `INSERT INTO outbound_bill_files (blob_id, src, ref_id, po_id, file_name, kind, original_size, uploaded_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [blob.blobId, lot.src, lot.id, lot.po_id, name, blob.kind, originalSize, userId],
  });
  const audited = await withEntity(tx, lot);
  await logAction({
    client: tx,
    userId,
    actionType: 'BILL_FILE_ADD',
    description: `Bill added — ${name} on ${lot.label}${sharedFrom ? ` (shared from ${sharedFrom})` : ''}`,
    entityType: audited.entityType,
    entityId: audited.entityId,
    entityRef: audited.entityRef,
  });
  return Number(r.lastInsertRowid);
}

// Puts the blob on each `others` lot that may share it; one that can't is
// skipped with the reason. Returns { added, skipped }.
async function attachToOthers(tx, base, others, blob, name, opts) {
  const added = [];
  const skipped = [];
  for (const other of others) {
    try {
      const lot = await lotOf(tx, other.src, other.id);
      canShare(base, lot);
      added.push({ src: lot.src, ref_id: lot.id, label: lot.label, id: await attachBlob(tx, lot, blob, name, opts) });
    } catch (err) {
      if (!err.status || err.status >= 500) throw err;
      skipped.push({ src: other.src, ref_id: other.id, reason: err.message });
    }
  }
  return { added, skipped };
}

async function inTx(work) {
  const tx = await db.transaction('write');
  try {
    const out = await work(tx);
    await tx.commit();
    return out;
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

// Labels for lots, by "src:id", read in one go for the lots of these POs.
async function labelsFor(client, poIds) {
  const ids = [...new Set(poIds.map(Number))];
  if (!ids.length) return new Map();
  const rows = await rowsOf(client, `SELECT * FROM (${LOTS}) WHERE po_id IN (${marks(ids.length)})`, ids);
  return new Map(rows.map((r) => [`${r.src}:${Number(r.id)}`, labelOf(r)]));
}

const SELECT_LIVE = `SELECT f.id, f.blob_id, f.src, f.ref_id, f.po_id, f.file_name, f.kind, f.uploaded_at, b.size, u.name AS uploaded_by_name
                       FROM outbound_bill_files f JOIN file_blobs b ON b.id = f.blob_id
                       LEFT JOIN users u ON u.id = f.uploaded_by
                      WHERE f.deleted_at IS NULL`;

const fileOut = (r) => ({
  id: Number(r.id),
  src: r.src,
  ref_id: Number(r.ref_id),
  name: r.file_name,
  kind: r.kind,
  size: Number(r.size),
  uploaded_by_name: r.uploaded_by_name ?? null,
  uploaded_at: r.uploaded_at,
});

// The live bills on one lot, oldest first, each with also_on: the other lots
// of its PO the same bill is on.
async function filesOfLot(client, src, id) {
  const rows = await rowsOf(client, `${SELECT_LIVE} AND f.src = ? AND f.ref_id = ? ORDER BY f.id`, [src, id]);
  if (!rows.length) return [];
  const poId = Number(rows[0].po_id);
  const blobIds = [...new Set(rows.map((r) => Number(r.blob_id)))];
  const shared = await rowsOf(client, `SELECT blob_id, src, ref_id FROM outbound_bill_files
                                        WHERE po_id = ? AND deleted_at IS NULL AND blob_id IN (${marks(blobIds.length)})
                                          AND NOT (src = ? AND ref_id = ?)
                                        ORDER BY id`, [poId, ...blobIds, src, id]);
  const labels = shared.length ? await labelsFor(client, [poId]) : new Map();
  return rows.map((r) => ({
    ...fileOut(r),
    also_on: shared.filter((s) => Number(s.blob_id) === Number(r.blob_id)).map((s) => ({
      src: s.src, ref_id: Number(s.ref_id), label: labels.get(`${s.src}:${Number(s.ref_id)}`) || `${kindWord(s.src)} #${s.ref_id}`,
    })),
  }));
}

// GET /api/bill-files/:src/:id -- the bills on one lot.
async function list(req, res, next) {
  try {
    res.json(await filesOfLot(db, srcOf(req.params.src), idOf(req.params.id)));
  } catch (err) { next(err); }
}

// POST /api/bill-files/:src/:id?name&gzip=1&original_size&also=receipt:13 --
// the body is the file. Stored once, it goes on the lot and on each `also` lot
// of the same kind on the same PO; one it can't go on is skipped with the reason.
async function upload(req, res, next) {
  try {
    const src = srcOf(req.params.src);
    const id = idOf(req.params.id);
    const name = files.cleanName(req.query.name);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw fail(400, 'Send the file itself as the request body');
    const also = alsoOf(req.query.also, { src, id });
    const opts = { userId: req.user.id, originalSize: pickedSize(req.query.original_size) };
    const out = await inTx(async (tx) => {
      const lot = await lotOf(tx, src, id);
      const blob = await files.storeBlob(tx, { bytes: req.body, gzip: req.query.gzip === '1' }, name);
      const fileId = await attachBlob(tx, lot, blob, name, opts);
      const others = await attachToOthers(tx, lot, also, blob, name, opts);
      const [row] = await rowsOf(tx, `${SELECT_LIVE} AND f.id = ?`, [fileId]);
      return { ...fileOut(row), also_added: others.added, also_skipped: others.skipped };
    });
    res.status(201).json(out);
  } catch (err) { next(err); }
}

// POST /api/bill-files/file/:fileId/share { lots: [{ src, id }] } -- puts a bill
// already on one lot onto others of the same kind on the same PO, stored once.
async function share(req, res, next) {
  try {
    const fileId = idOf(req.params.fileId);
    const lots = Array.isArray(req.body?.lots) ? req.body.lots : null;
    if (!lots || !lots.length) throw fail(400, 'lots must be a non-empty list of { src, id }');
    if (lots.length > ALSO_MAX) throw fail(400, `Choose at most ${ALSO_MAX} lots at a time`);
    const targets = lots.map((l) => ({ src: srcOf(l?.src), id: idOf(l?.id) }));
    const out = await inTx(async (tx) => {
      const [f] = await rowsOf(tx, 'SELECT * FROM outbound_bill_files WHERE id = ? AND deleted_at IS NULL', [fileId]);
      if (!f) throw fail(404, 'Bill not found');
      const labels = await labelsFor(tx, [f.po_id]);
      const from = labels.get(`${f.src}:${Number(f.ref_id)}`) || `${kindWord(f.src)} #${f.ref_id}`;
      const base = { ...(await shareBaseOf(tx, f.src, Number(f.ref_id))), po_id: Number(f.po_id) };
      return attachToOthers(tx, base, targets, { blobId: Number(f.blob_id), kind: f.kind }, f.file_name, {
        userId: req.user.id, originalSize: f.original_size == null ? null : Number(f.original_size), sharedFrom: from,
      });
    });
    res.json(out);
  } catch (err) { next(err); }
}

// The live lots of a PO, receipts first and then challan lines in chain order
// (Stitching, Packing, a warehouse, Third Party), each with its bill count.
async function lotsOfPo(client, poId, src) {
  const rows = await rowsOf(client, `SELECT * FROM (${LOTS}) WHERE po_id = ? AND gone IS NULL ${src ? 'AND src = ?' : ''}`,
    src ? [poId, src] : [poId]);
  const counts = await rowsOf(client, `SELECT src, ref_id, COUNT(*) AS n FROM outbound_bill_files
                                        WHERE po_id = ? AND deleted_at IS NULL GROUP BY src, ref_id`, [poId]);
  const countOf = new Map(counts.map((c) => [`${c.src}:${Number(c.ref_id)}`, Number(c.n)]));
  const stageAt = (s) => (STAGES.indexOf(s) === -1 ? STAGES.length : STAGES.indexOf(s));
  return rows
    .map((r) => ({ ...lotOut(r), created_at: r.created_at, bill_file_count: countOf.get(`${r.src}:${Number(r.id)}`) || 0 }))
    .sort((a, b) => (a.src === b.src ? 0 : a.src === 'receipt' ? -1 : 1)
      || (a.src === 'entry' ? stageAt(a.stage) - stageAt(b.stage) || String(a.stage_label).localeCompare(String(b.stage_label)) : 0)
      || String(a.created_at).localeCompare(String(b.created_at))
      || String(a.challan_no ?? '').localeCompare(String(b.challan_no ?? ''), 'en', { numeric: true })
      || (a.challan_line_no ?? 0) - (b.challan_line_no ?? 0)
      || a.id - b.id)
    .map(({ created_at: _c, ...lot }) => lot);
}

const srcFilter = (v) => (v == null || v === '' ? null : srcOf(v));

// GET /api/bill-files/po/:poId/lots?src=receipt|entry&for=entry:12 -- every
// lot of the PO that can take a bill: the PO page's Bills panel, and with
// `for` the lots that may share a bill with that one (the "also covers" list).
async function poLots(req, res, next) {
  try {
    const poId = idOf(req.params.poId, 'poId');
    const forLot = await forLotOf(db, req.query.for);
    const lots = await lotsOfPo(db, poId, srcFilter(req.query.src));
    res.json(forLot ? lots.filter((l) => !whyNotShare(forLot, l)) : lots);
  } catch (err) { next(err); }
}

// GET /api/bill-files/po/:poId/files?src=receipt|entry&for=entry:12 -- each
// distinct bill on the PO's lots once, with the lots it is on: "Attach an
// existing bill". With `for`, only the bills on lots that may share with it.
async function poFiles(req, res, next) {
  try {
    const poId = idOf(req.params.poId, 'poId');
    const src = srcFilter(req.query.src);
    const forLot = await forLotOf(db, req.query.for);
    let rows = await rowsOf(db, `${SELECT_LIVE} AND f.po_id = ? ${src ? 'AND f.src = ?' : ''} ORDER BY f.id`, src ? [poId, src] : [poId]);
    if (forLot && rows.length) {
      const lots = await rowsOf(db, `SELECT src, id, po_id, parent_key FROM (${LOTS}) WHERE po_id = ?`, [poId]);
      const shareable = new Set(lots
        .filter((l) => !whyNotShare(forLot, { src: l.src, po_id: Number(l.po_id), parent_key: l.parent_key ?? null }))
        .map((l) => `${l.src}:${Number(l.id)}`));
      const blobs = new Set(rows.filter((r) => shareable.has(`${r.src}:${Number(r.ref_id)}`)).map((r) => Number(r.blob_id)));
      rows = rows.filter((r) => r.src === forLot.src && blobs.has(Number(r.blob_id)));
    }
    const labels = rows.length ? await labelsFor(db, [poId]) : new Map();
    const byBlob = new Map();
    for (const r of rows) {
      const key = `${r.src}:${Number(r.blob_id)}`;
      if (!byBlob.has(key)) {
        // The bill's first live row stands for it: that is what share() takes.
        byBlob.set(key, {
          file_id: Number(r.id), src: r.src, name: r.file_name, kind: r.kind, size: Number(r.size),
          uploaded_by_name: r.uploaded_by_name ?? null, uploaded_at: r.uploaded_at, on: [],
        });
      }
      byBlob.get(key).on.push({ src: r.src, ref_id: Number(r.ref_id), label: labels.get(`${r.src}:${Number(r.ref_id)}`) || `${kindWord(r.src)} #${r.ref_id}` });
    }
    res.json([...byBlob.values()]);
  } catch (err) { next(err); }
}

// GET /api/bill-files/file/:fileId -- the file itself, shown inline (or as a
// download with ?download=1). A removed bill is not served.
async function download(req, res, next) {
  try {
    const file = await files.readFile(db, idOf(req.params.fileId));
    if (!file) throw fail(404, 'Bill not found');
    files.sendFile(res, file, { inline: req.query.download !== '1' });
  } catch (err) { next(err); }
}

// DELETE /api/bill-files/file/:fileId?all=1 -- takes the bill off its lot, or
// with all=1 off every lot of the PO it is on. Soft, kept for the record.
async function remove(req, res, next) {
  try {
    const fileId = idOf(req.params.fileId);
    const all = req.query.all === '1';
    const removed = await inTx(async (tx) => {
      const [f] = await rowsOf(tx, 'SELECT * FROM outbound_bill_files WHERE id = ? AND deleted_at IS NULL', [fileId]);
      if (!f) throw fail(404, 'Bill not found');
      const rows = all
        ? await rowsOf(tx, `SELECT * FROM outbound_bill_files
                             WHERE blob_id = ? AND po_id = ? AND src = ? AND deleted_at IS NULL ORDER BY id`, [f.blob_id, f.po_id, f.src])
        : [f];
      const labels = await labelsFor(tx, [f.po_id]);
      const out = [];
      for (const row of rows) {
        const { rowsAffected } = await tx.execute({
          sql: "UPDATE outbound_bill_files SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ? AND deleted_at IS NULL",
          args: [req.user.id, row.id],
        });
        if (!rowsAffected) continue;
        const label = labels.get(`${row.src}:${Number(row.ref_id)}`) || `${kindWord(row.src)} #${row.ref_id}`;
        const lot = await withEntity(tx, {
          src: row.src,
          id: Number(row.ref_id),
          entityType: row.src === 'receipt' ? 'outbound_po_line' : 'stitching_entry',
          entityId: row.src === 'receipt' ? null : Number(row.ref_id),
          entityRef: null,
        });
        await logAction({
          client: tx,
          userId: req.user.id,
          actionType: 'BILL_FILE_REMOVE',
          description: `Bill removed — ${row.file_name} from ${label}`,
          entityType: lot.entityType,
          entityId: lot.entityId,
        });
        out.push({ id: Number(row.id), src: row.src, ref_id: Number(row.ref_id) });
      }
      return out;
    });
    res.json({ ok: true, removed });
  } catch (err) { next(err); }
}

module.exports = {
  list, upload, share, poLots, poFiles, download, remove,
};
