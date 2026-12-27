const db = require('../config/db');
const { logAction, diffFields } = require('../services/auditLog.service');
const { isValidDateString } = require('../utils/dateValidation');
const {
  billLines, storedBills, billsText, billNoError, billDateError, billNoConflicts, isBillNoUniqueViolation,
} = require('../services/billNo');
const { rtvQualifies, DN_DISPOSED } = require('../services/rtv.service');
const { textRef } = require('./rtv.controller');
const { holderCodeSql, incomingLabelSql, lotIncomingLabelSql } = require('../services/stitching.service');

// The Incoming No as ROMS prints it (115) -- see holderCodeSql. `hp` is the
// lot's Stage Party, `osp`/`ohp` the origin receipt's prefix and party.
const RECEIPT_CODE_SQL = holderCodeSql('COALESCE(sp.stage, r.direct_stage)', 'sp.prefix', 'hp.inc_code');
const ORIGIN_CODE_SQL = holderCodeSql('COALESCE(osp.stage, orr.direct_stage)', 'osp.prefix', 'ohp.inc_code');
const ENTRY_LABEL_SQL = lotIncomingLabelSql({
  src: "'entry'",
  stage: 'e.stage',
  holderCode: holderCodeSql('e.stage', 'sp.prefix', 'hp.inc_code'),
  originCode: ORIGIN_CODE_SQL,
  originLabel: incomingLabelSql(ORIGIN_CODE_SQL, 'orr.incoming_no'),
});

// The RAMS integration: Tally -> RAMS -> ROMS.
//
// RAMS reads Royal Mart's Tally books and links each marketplace PO to the
// Tally invoice and credit note that settle it. It reads ROMS's references
// here, and writes Tally's numbers back into the manual fields they belong in --
// exactly as Tally prints them (607/RM/26-27), and only through the same rules
// a person editing the page is held to. Every request runs as the tally-sync
// system user (serviceAuth.js), so every write is audited as "Tally Sync".
//
// A write is COMPARE-AND-SET on the value RAMS last read (`expected`): blank,
// or the number staff typed. If a person changed the field since, the write is
// refused and left for them -- a person typing at the same moment always wins.
// Which typed values RAMS may replace is RAMS's policy, not ROMS's: ROMS checks
// only that the field still holds what RAMS saw, and that the new value is one
// ROMS would accept from anyone.

// ---------------------------------------------------------------- references

// What RAMS matches against. The columns mirror RAMS's own reader
// (agent/src/roms/refs.js) so RAMS can switch to this API without a change of
// shape. Each is paged on a stable order.
const REFS = {
  vendors: { select: 'name, is_active', from: 'vendors', order: 'name' },
  products: { select: 'id, sku_code, description, category', from: 'products', order: 'id' },
  'vendor-codes': {
    select: 'c.id, c.vendor, c.vendor_item_code, c.product_id, p.sku_code',
    from: 'product_vendor_codes c JOIN products p ON p.id = c.product_id',
    order: 'c.id',
  },
  pos: {
    select: `po_id, vendor, vendor_po_id, po_date, status, party_name, city, dispatch_date,
             bill_no, bill_date, grn_status, grn_date, grn_qty, grn_number,
             discrepancy_qty, discrepancy_number, created_at, updated_at`,
    from: 'marketplace_pos',
    order: 'po_id',
  },
  // The SKU comes the way ROMS maps it: vendor + item code -> product. rate (per
  // unit, before tax) and gst_pct are what the marketplace PO printed: this is
  // the only way they leave ROMS, which never displays them (migration 116).
  lines: {
    select: 'l.po_id, l.line_no, l.item_code, l.qty, pr.sku_code, l.rate, l.gst_pct',
    from: `marketplace_po_lines l
           JOIN marketplace_pos p ON p.po_id = l.po_id
           LEFT JOIN product_vendor_codes c ON c.vendor = p.vendor AND c.vendor_item_code = l.item_code
           LEFT JOIN products pr ON pr.id = c.product_id`,
    order: 'l.po_id, l.line_no',
  },
  rtv: {
    select: 'id, po_id, rtv_no, dn_number, status, delivered, delivery_date, cn_number, cn_date, updated_at',
    from: 'rtv_returns',
    order: 'id',
  },

  // RAMS Purchase Reports: what was bought and what was handed on, so the
  // accounts can check each bill or challan and have it approved. READ ONLY --
  // nothing here writes, and every figure is one ROMS already holds.
  //
  // One row per live receipt on a live line of a PO that is not Deleted.
  // goes_to_stitching says which RAMS page it belongs on (Warehouse when 0,
  // Stitching when 1) -- a stage on the receipt, or else the tick reached
  // through the triple a line carries, the rule that puts a receipt on the
  // Stitching page here. The Incoming No comes in its two
  // parts, the way every ROMS screen prints it (prefix then number).
  'purchase-receipts': {
    select: `r.id, r.line_id, p.id AS po_id, p.company_id, co.name AS company_name,
             p.vendor_id, v.name AS vendor_name,
             l.category, l.item_name, l.variant, l.rate AS po_rate,
             COALESCE(r.unit_metric, l.unit_metric) AS unit_metric,
             r.received_qty, r.qty_in_metres, r.received_rate, r.bill_no,
             sp.prefix AS incoming_prefix, r.incoming_no,
             -- The Incoming No as ROMS prints it (115): the Stage Party's code
             -- or the warehouse's prefix, then the number -- SSW-21 and SVS-21
             -- are two deliveries even when one vendor sent both.
             ${incomingLabelSql(RECEIPT_CODE_SQL, 'r.incoming_no')} AS incoming_label,
             COALESCE(sp.stage, r.direct_stage) AS stage, w.name AS warehouse_name,
             -- A receipt booked with a stage is a Stitching lot for good, even
             -- once its article is unticked (2026-12-27): only its later
             -- receipts belong on the Warehouse page.
             CASE WHEN op.goes_to_stitching = 1 OR r.incoming_prefix_id IS NOT NULL OR r.direct_stage IS NOT NULL
                  THEN 1 ELSE 0 END AS goes_to_stitching,
             r.created_at, r.updated_at`,
    from: `outbound_po_line_receipts r
           JOIN outbound_po_lines l ON l.id = r.line_id
           JOIN outbound_pos p ON p.id = l.po_id
           JOIN outbound_vendors v ON v.id = p.vendor_id
           LEFT JOIN companies co ON co.id = p.company_id
           LEFT JOIN outbound_products op ON op.category = l.category AND op.item_name = l.item_name
             AND op.unit_metric = l.unit_metric
           LEFT JOIN stitching_prefixes sp ON sp.id = r.incoming_prefix_id
           LEFT JOIN warehouses w ON w.id = COALESCE(sp.warehouse_id, r.warehouse_id)
           LEFT JOIN stitching_parties hp ON hp.name = r.stage_party_name COLLATE NOCASE`,
    where: "r.deleted_at IS NULL AND l.deleted_at IS NULL AND p.status <> 'Deleted'",
    order: 'r.id',
  },
  // One row per live challan line -- write-offs and withdrawn challans left
  // out, since neither is a document anyone bills against. from_stage is the
  // stage the goods LEFT, whose rate the challan carries (per metre out of
  // Processing, per dozen after -- rate_unit says which). The PO, vendor and
  // article are the chain's origin receipt's.
  'purchase-challans': {
    select: `e.id, e.challan_no, e.challan_line_no, e.party_name,
             COALESCE(pe.stage, psp.stage, pr.direct_stage) AS from_stage, e.stage AS to_stage,
             CASE WHEN e.parent_receipt_id IS NOT NULL THEN 'receipt' ELSE 'entry' END AS parent_src,
             COALESCE(e.parent_receipt_id, e.parent_entry_id) AS parent_id,
             sp.prefix AS incoming_prefix, e.incoming_no, e.origin_receipt_id,
             -- The lot's label (115): the holder's code ahead of the OG.
             ${ENTRY_LABEL_SQL} AS incoming_label,
             p.id AS po_id, p.company_id, co.name AS company_name, p.vendor_id, v.name AS vendor_name,
             l.category, l.item_name, l.variant,
             e.sent_qty, e.sent_dozens, e.received_qty, e.received_dozens,
             e.process_rate, e.rate_unit, w.name AS warehouse_name,
             e.created_at, e.updated_at`,
    from: `stitching_entries e
           JOIN outbound_po_line_receipts orr ON orr.id = e.origin_receipt_id
           JOIN outbound_po_lines l ON l.id = orr.line_id
           JOIN outbound_pos p ON p.id = l.po_id
           JOIN outbound_vendors v ON v.id = p.vendor_id
           LEFT JOIN companies co ON co.id = p.company_id
           LEFT JOIN stitching_prefixes sp ON sp.id = e.incoming_prefix_id
           LEFT JOIN warehouses w ON w.id = sp.warehouse_id
           LEFT JOIN outbound_po_line_receipts pr ON pr.id = e.parent_receipt_id
           LEFT JOIN stitching_prefixes psp ON psp.id = pr.incoming_prefix_id
           LEFT JOIN stitching_entries pe ON pe.id = e.parent_entry_id
           LEFT JOIN stitching_parties hp ON hp.name = e.stage_party_name COLLATE NOCASE
           LEFT JOIN stitching_prefixes osp ON osp.id = orr.incoming_prefix_id
           LEFT JOIN stitching_parties ohp ON ohp.name = orr.stage_party_name COLLATE NOCASE`,
    where: "e.deleted_at IS NULL AND e.write_off_reason IS NULL AND p.status <> 'Deleted'",
    order: 'e.id',
  },
};

const REFS_PAGE_SIZE = 500;
const REFS_PAGE_SIZE_MAX = 1000;

// GET /api/integration/refs/:resource?page=1&page_size=500
async function refs(req, res, next) {
  try {
    const ref = Object.prototype.hasOwnProperty.call(REFS, req.params.resource) ? REFS[req.params.resource] : null;
    if (!ref) return res.status(404).json({ message: `Unknown reference — use one of ${Object.keys(REFS).join(', ')}` });
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(REFS_PAGE_SIZE_MAX, Math.max(1, Number.parseInt(req.query.page_size, 10) || REFS_PAGE_SIZE));
    // A fixed string from REFS above, never anything from the request.
    const where = ref.where ? ` WHERE ${ref.where}` : '';
    const [{ rows: [{ total }] }, { rows }] = await Promise.all([
      db.execute(`SELECT COUNT(*) AS total FROM ${ref.from}${where}`),
      db.execute({
        sql: `SELECT ${ref.select} FROM ${ref.from}${where} ORDER BY ${ref.order} LIMIT ? OFFSET ?`,
        args: [pageSize, (page - 1) * pageSize],
      }),
    ]);
    res.json({ rows, total: Number(total), page, page_size: pageSize });
  } catch (err) { next(err); }
}

// ---------------------------------------------------------------- auto-fill

const AUTOFILL_MAX_ITEMS = 200;
const NOTE_MAX = 200;

const text = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const reject = (reason) => ({ result: 'rejected', reason });
const changedReason = (field, now, expected) => `${field} is now ${now == null ? 'blank' : `"${billsText(now)}"`}, not ${expected == null ? 'blank' : `"${billsText(expected)}"`} as RAMS read it — left for a person`;

// The parts every item shares, or a rejection. The date is each target's own to
// check when it takes more than one (`dates`).
function readItem(item, { dates = false } = {}) {
  if (!Object.prototype.hasOwnProperty.call(item, 'expected')) {
    return { error: 'expected is required — the value RAMS read (null for a blank field)' };
  }
  const value = text(item.value);
  const date = text(item.date);
  if (!value) return { error: 'value is required' };
  if (!date || !(dates ? billLines(date) : [date]).every(isValidDateString)) return { error: 'date must be a valid YYYY-MM-DD date' };
  return { value, date, expected: text(item.expected), note: text(item.note) && text(item.note).slice(0, NOTE_MAX) };
}

// Builty Bill No + Bill Date. A PO billed on several invoices sends one number
// per line in `value` and the date of each on the same line of `date`.
async function fillBill(item, { user, dryRun }) {
  const read = readItem(item, { dates: true });
  if (read.error) return reject(read.error);
  const { expected, note } = read;
  const value = storedBills(read.value);
  const date = storedBills(read.date);
  const formatError = billNoError(value) || billDateError(value, date);
  if (formatError) return reject(formatError);

  const poId = text(item.po_id);
  const { rows } = await db.execute({
    sql: 'SELECT po_id, status, bill_no, bill_date FROM marketplace_pos WHERE po_id = ?',
    args: [poId],
  });
  if (!rows.length) return reject('PO not found');
  const current = rows[0];
  if (current.status === 'Deleted') return reject('PO is deleted');
  if (current.bill_no === value && current.bill_date === date) return { result: 'skipped', reason: 'Already set' };
  if ((current.bill_no ?? null) !== expected) return reject(changedReason('Bill no', current.bill_no, expected));
  const taken = async (client) => {
    if (value === current.bill_no) return null;
    const [dup] = await billNoConflicts(client, value, poId);
    return dup ? reject(`Bill no "${dup.bill}" is already used on PO ${dup.po_id}`) : null;
  };
  const clash = await taken(db);
  if (clash) return clash;
  const change = { old: current.bill_no ?? null, new: value };
  if (dryRun) return { result: 'would_apply', ...change };

  const tx = await db.transaction('write');
  try {
    // Asked again now that no other save can come in between: the UNIQUE index
    // can't see one number among several.
    const clashNow = await taken(tx);
    if (clashNow) {
      await tx.rollback();
      return clashNow;
    }
    const { rowsAffected } = await tx.execute({
      sql: `UPDATE marketplace_pos SET bill_no = ?, bill_date = ?, updated_by = ?, updated_at = datetime('now')
             WHERE po_id = ? AND status <> 'Deleted' AND bill_no IS ?`,
      args: [value, date, user.id, poId, expected],
    });
    if (!rowsAffected) {
      await tx.rollback();
      return reject('Bill no changed while it was being filled — left for a person');
    }
    await logAction({
      client: tx,
      userId: user.id,
      actionType: 'ORDER_SUMMARY_AUTOFILL',
      description: `Tally Sync set bill no on ${poId}: ${billsText(current.bill_no) || '—'} → ${billsText(value)} (${billsText(date)})${note ? ` — ${note}` : ''}`,
      entityType: 'marketplace_po',
      entityRef: poId,
      changes: diffFields(current, { bill_no: value, bill_date: date }, ['bill_no', 'bill_date']),
    });
    await tx.commit();
    return { result: 'applied', ...change };
  } catch (e) {
    await tx.rollback();
    // The pre-check can miss a bill no another save took a moment ago.
    if (isBillNoUniqueViolation(e)) return reject(`Bill no "${billsText(value)}" is already used on another PO`);
    throw e;
  }
}

// RTV Credit Note Number + CN Date -- the PATCH /api/rtv/:id rules for those two
// fields: the PO must still be on the RTV page, and a DN - Disposed row takes no
// credit note.
async function fillRtvCn(item, { user, dryRun }) {
  const { value: raw, date, expected, note, error } = readItem(item);
  if (error) return reject(error);
  let value;
  try { value = textRef(raw, 'Credit Note Number'); } catch (e) {
    if (e.status === 400) return reject(e.message);
    throw e;
  }

  const poId = text(item.po_id);
  const { rows } = await db.execute({
    sql: `SELECT r.id, r.po_id, r.rtv_no, r.status, r.cn_number, r.cn_date,
                 p.status AS po_status, p.grn_status, p.discrepancy_qty
            FROM rtv_returns r JOIN marketplace_pos p ON p.po_id = r.po_id
           WHERE r.po_id = ?`,
    args: [poId],
  });
  if (!rows.length) return reject('No RTV row for this PO');
  const current = rows[0];
  if (!rtvQualifies({ status: current.po_status, grn_status: current.grn_status, discrepancy_qty: current.discrepancy_qty })) {
    return reject(`PO ${poId} is no longer returned or short on the GRN page — this RTV is closed to edits`);
  }
  if (current.status === DN_DISPOSED) return reject(`RTV ${current.rtv_no} is ${DN_DISPOSED} — no credit note follows`);
  if (current.cn_number === value && current.cn_date === date) return { result: 'skipped', reason: 'Already set' };
  if ((current.cn_number ?? null) !== expected) return reject(changedReason('Credit Note Number', current.cn_number, expected));
  const change = { old: current.cn_number ?? null, new: value };
  if (dryRun) return { result: 'would_apply', ...change };

  const tx = await db.transaction('write');
  try {
    const { rowsAffected } = await tx.execute({
      sql: `UPDATE rtv_returns SET cn_number = ?, cn_date = ?, updated_by = ?, updated_at = datetime('now')
             WHERE id = ? AND cn_number IS ? AND (status IS NULL OR status <> ?)`,
      args: [value, date, user.id, current.id, expected, DN_DISPOSED],
    });
    if (!rowsAffected) {
      await tx.rollback();
      return reject('Credit Note Number changed while it was being filled — left for a person');
    }
    await logAction({
      client: tx,
      userId: user.id,
      actionType: 'RTV_AUTOFILL',
      description: `Tally Sync set credit note on RTV ${current.rtv_no} (PO ${poId}): ${current.cn_number || '—'} → ${value} (${date})${note ? ` — ${note}` : ''}`,
      entityType: 'rtv_return',
      entityId: Number(current.id),
      changes: diffFields(current, { cn_number: value, cn_date: date }, ['cn_number', 'cn_date']),
    });
    await tx.commit();
    return { result: 'applied', ...change };
  } catch (e) { await tx.rollback(); throw e; }
}

const TARGETS = { bill: fillBill, rtv_cn: fillRtvCn };

// POST /api/integration/autofill
//   { items: [{ target: 'bill' | 'rtv_cn', po_id, value, date, expected, note? }], dry_run? }
// (a bill's `value` and `date` may hold several, one per line)
// Each item stands alone -- its own checks, its own transaction -- and gets a
// result: applied, would_apply (dry run), skipped (already so) or rejected, with
// the reason. A rejected item never stops the rest.
async function autofill(req, res, next) {
  try {
    const { items, dry_run: dryRun } = req.body || {};
    if (!Array.isArray(items) || !items.length) return res.status(400).json({ message: 'items must be a non-empty array' });
    if (items.length > AUTOFILL_MAX_ITEMS) return res.status(400).json({ message: `At most ${AUTOFILL_MAX_ITEMS} items per request` });

    const results = [];
    for (const [index, item] of items.entries()) {
      const base = { index, target: item?.target ?? null, po_id: item?.po_id ?? null };
      const fill = item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(TARGETS, item.target) ? TARGETS[item.target] : null;
      if (!fill) {
        results.push({ ...base, ...reject(`target must be one of ${Object.keys(TARGETS).join(', ')}`) });
        continue;
      }
      results.push({ ...base, ...(await fill(item, { user: req.user, dryRun: Boolean(dryRun) })) });
    }
    const count = (r) => results.filter((x) => x.result === r).length;
    res.json({
      dry_run: Boolean(dryRun),
      applied: count('applied'), would_apply: count('would_apply'), skipped: count('skipped'), rejected: count('rejected'),
      results,
    });
  } catch (err) { next(err); }
}

module.exports = { refs, autofill, REFS, AUTOFILL_MAX_ITEMS };
