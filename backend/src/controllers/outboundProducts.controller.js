const db = require('../config/db');
const { logAction, diffFields } = require('../services/auditLog.service');

const OUTBOUND_PRODUCT_FIELDS = ['category', 'item_name', 'unit_metric', 'receive_unit_metric', 'is_active', 'goes_to_stitching'];

// The unit this article ARRIVES and is billed in, when that is not the unit it
// is ordered in (migration 112): Socks ordered in doz arrive in pcs, fabric
// ordered in Taga arrives in mtr. A receipt is offered it first, and the ordered
// unit stays selectable. Optional -- blank means receipts use the ordered unit.
// Free text like unit_metric itself, but never the same unit: that would offer
// one choice twice. Returns [value, error].
const sameUnit = (a, b) => normName(a).toLowerCase() === normName(b).toLowerCase();
function resolveReceiveUnit(raw, unitMetric) {
  const v = normName(raw);
  if (!v) return [null, null];
  if (v.length > 50) return [null, 'Receive in must be 50 characters or less'];
  if (sameUnit(v, unitMetric)) return [null, 'Receive in must be a different unit from the Unit Metric'];
  return [v, null];
}

// Whether this article goes through the Stitching page: 1 or 0.
//
// The tick decides THAT it does; its unit metric decides HOW -- bought in
// dozens or pieces it starts at Stitching, in taga or metres at Processing
// (umKind in stitching.service.js). Migration 091 briefly made this a
// None / Fabric / Readymade choice, which said the UM's job a second time, and
// 093 dropped its column. A browser tab still holding that form sends
// stitching_type instead, so it is read as a tick (any value) or an untick
// (empty) rather than letting the save silently change nothing.
function resolveStitching(body, current = null) {
  const has = (k) => Object.prototype.hasOwnProperty.call(body || {}, k);
  if (has('goes_to_stitching')) return body.goes_to_stitching ? 1 : 0;
  if (has('stitching_type')) return String(body.stitching_type ?? '').trim() ? 1 : 0;
  return current ? (Number(current.goes_to_stitching) ? 1 : 0) : 0;
}

// Receipts of this exact (category, item_name, unit_metric) triple that are
// lots on the Stitching page right now -- the same qualification LOTS_CTE
// applies: a live receipt with a stage, on a live line of a live PO. COLLATE
// NOCASE because the LOTS_CTE join compares against the master's NOCASE columns.
async function liveLotCount(product) {
  const { rows } = await db.execute({
    sql: `SELECT COUNT(*) AS n
            FROM outbound_po_line_receipts r
            JOIN outbound_po_lines l ON l.id = r.line_id AND l.deleted_at IS NULL
            JOIN outbound_pos p ON p.id = l.po_id AND p.status <> 'Deleted'
           WHERE r.deleted_at IS NULL
             AND (r.incoming_prefix_id IS NOT NULL OR r.direct_stage IS NOT NULL)
             AND l.category = ? COLLATE NOCASE AND l.item_name = ? COLLATE NOCASE
             AND l.unit_metric = ? COLLATE NOCASE`,
    args: [product.category, product.item_name, product.unit_metric],
  });
  return Number(rows[0]?.n) || 0;
}

function normName(v) {
  return v == null ? '' : String(v).trim();
}

// The taxonomy is case-insensitive (the table declares COLLATE NOCASE), so
// every in-JS comparison has to lowercase both sides to agree with the DB.
const pairKey = (c, i) => `${normName(c).toLowerCase()}|${normName(i).toLowerCase()}`;

// How many onboarded packaging products sit under each (category, item_name).
// Two queries plus a JS join rather than a correlated subquery, matching the
// vendor_count computation in packagingRawMaterials.controller.js.
async function loadUsageCounts() {
  const { rows } = await db.execute('SELECT category, item_name FROM packaging_raw_materials');
  const counts = new Map();
  for (const r of rows) {
    const k = pairKey(r.category, r.item_name);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return counts;
}

async function list(req, res, next) {
  try {
    const [{ rows }, counts] = await Promise.all([
      db.execute(
        `SELECT p.id, p.category, p.item_name, p.unit_metric, p.receive_unit_metric, p.is_active, p.goes_to_stitching,
                p.created_at, p.updated_at, u.name AS updated_by_name
         FROM outbound_products p
         LEFT JOIN users u ON u.id = p.updated_by
         ORDER BY p.is_active DESC, p.category ASC, p.item_name ASC`
      ),
      loadUsageCounts(),
    ]);
    res.json(rows.map(r => ({
      ...r,
      products_using: counts.get(pairKey(r.category, r.item_name)) || 0,
    })));
  } catch (err) { next(err); }
}

async function create(req, res, next) {
  try {
    const category = normName(req.body?.category);
    const itemName = normName(req.body?.item_name);
    const unitMetric = normName(req.body?.unit_metric);
    if (!category) return res.status(400).json({ message: 'category is required' });
    if (!itemName) return res.status(400).json({ message: 'item_name is required' });
    if (!unitMetric) return res.status(400).json({ message: 'unit_metric is required' });
    const [receiveUnit, receiveError] = resolveReceiveUnit(req.body?.receive_unit_metric, unitMetric);
    if (receiveError) return res.status(400).json({ message: receiveError });
    const stitching = resolveStitching(req.body);

    const { rows } = await db.execute({
      sql: `INSERT INTO outbound_products (category, item_name, unit_metric, receive_unit_metric, goes_to_stitching,
              updated_by, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
            RETURNING id, category, item_name, unit_metric, receive_unit_metric, is_active, goes_to_stitching,
                      created_at, updated_at`,
      args: [category, itemName, unitMetric, receiveUnit, stitching, req.user.id],
    });
    await logAction({
      userId: req.user.id,
      actionType: 'OUTBOUND_PRODUCT_CREATE',
      description: `Added outbound product ${category} / ${itemName} (${unitMetric})`
        + (receiveUnit ? `, received in ${receiveUnit}` : ''),
      entityType: 'outbound_product',
      entityId: rows[0].id,
    });
    res.status(201).json({ ...rows[0], products_using: 0 });
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ message: 'This category + item name + unit metric is already in the Outbound Product List' });
    }
    next(err);
  }
}

async function update(req, res, next) {
  try {
    const { id } = req.params;
    const has = (k) => Object.prototype.hasOwnProperty.call(req.body || {}, k);
    const { rows: existing } = await db.execute({
      sql: `SELECT id, category, item_name, unit_metric, receive_unit_metric, is_active, goes_to_stitching
            FROM outbound_products WHERE id = ?`,
      args: [id],
    });
    if (!existing.length) return res.status(404).json({ message: 'Outbound product not found' });
    const current = existing[0];

    let nextCategory = current.category;
    if (has('category')) {
      const c = normName(req.body.category);
      if (!c) return res.status(400).json({ message: 'category cannot be empty' });
      nextCategory = c;
    }
    let nextItemName = current.item_name;
    if (has('item_name')) {
      const n = normName(req.body.item_name);
      if (!n) return res.status(400).json({ message: 'item_name cannot be empty' });
      nextItemName = n;
    }
    let nextUnitMetric = current.unit_metric;
    if (has('unit_metric')) {
      const m = normName(req.body.unit_metric);
      if (!m) return res.status(400).json({ message: 'unit_metric cannot be empty' });
      nextUnitMetric = m;
    }
    let nextActive = current.is_active;
    if (has('is_active')) nextActive = req.body.is_active ? 1 : 0;

    // The arrival unit, judged against the unit metric the row will have. A
    // change to it never touches a receipt already taken: each stores the unit
    // it was counted in, and the receipt form keeps that one on offer.
    let nextReceiveUnit = current.receive_unit_metric ?? null;
    if (has('receive_unit_metric') || has('unit_metric')) {
      const [v, err] = resolveReceiveUnit(
        has('receive_unit_metric') ? req.body.receive_unit_metric : current.receive_unit_metric,
        nextUnitMetric,
      );
      if (err) return res.status(400).json({ message: err });
      nextReceiveUnit = v;
    }

    // Whether this article travels the Stitching stages. Ticking it is what makes
    // a receipt of it demand a stage -- so it is a master decision, not names
    // baked into code.
    const nextStitching = resolveStitching(req.body, current);

    // UNTICKING is refused while the article has lots on the Stitching page:
    // they would drop off it without a trace. Ticking is always allowed -- its
    // older receipts carry no stage, so they are not lots and stay where they are.
    if (Number(current.goes_to_stitching) && !nextStitching) {
      const lots = await liveLotCount(current);
      if (lots > 0) {
        return res.status(409).json({
          message: `${current.item_name} has ${lots} lot${lots !== 1 ? 's' : ''} on the Stitching page — it must keep going through Stitching`,
        });
      }
    }

    // Renaming the identity pair is cascaded onto every packaging product
    // onboarded under it (and, transitively, any vendor mapping onto those),
    // since both packaging_raw_materials and outbound_vendor_articles match
    // by this same text pair rather than by id. Casing-only corrections keep
    // matching either way, since the comparison is NOCASE.
    const counts = await loadUsageCounts();
    const usage = counts.get(pairKey(current.category, current.item_name)) || 0;
    const renamed = pairKey(nextCategory, nextItemName) !== pairKey(current.category, current.item_name);

    const changes = diffFields(
      current,
      {
        category: nextCategory, item_name: nextItemName, unit_metric: nextUnitMetric,
        receive_unit_metric: nextReceiveUnit,
        is_active: nextActive, goes_to_stitching: nextStitching,
      },
      OUTBOUND_PRODUCT_FIELDS,
    );

    // The unit metric lives here now, so a change to it has to reach the
    // packaging products that inherited it -- otherwise the master and the
    // catalog silently disagree. outbound_po_lines.unit_metric is deliberately
    // left alone: migration 057 made it a historical snapshot.
    const metricChanged = nextUnitMetric !== current.unit_metric;
    const tx = await db.transaction('write');
    let updated;
    try {
      const { rows } = await tx.execute({
        sql: `UPDATE outbound_products
              SET category = ?, item_name = ?, unit_metric = ?, receive_unit_metric = ?, is_active = ?,
                  goes_to_stitching = ?, updated_by = ?, updated_at = datetime('now')
              WHERE id = ?
              RETURNING id, category, item_name, unit_metric, receive_unit_metric, is_active, goes_to_stitching,
                        created_at, updated_at`,
        args: [nextCategory, nextItemName, nextUnitMetric, nextReceiveUnit, nextActive, nextStitching, req.user.id, id],
      });
      updated = rows[0];

      if (renamed) {
        // Cascade into vendor mappings first, while packaging_raw_materials
        // still holds the old exact-text pair to match against (its own
        // rename happens below, using the same OLD pair in its WHERE).
        const { rows: oldPairs } = await tx.execute({
          sql: `SELECT DISTINCT category, item_name FROM packaging_raw_materials
                WHERE LOWER(category) = LOWER(?) AND LOWER(item_name) = LOWER(?)`,
          args: [current.category, current.item_name],
        });
        for (const p of oldPairs) {
          await tx.execute({
            sql: `UPDATE outbound_vendor_articles SET category = ?, item_name = ?
                  WHERE category = ? AND item_name = ?`,
            args: [nextCategory, nextItemName, p.category, p.item_name],
          });
        }
      }

      if (renamed || metricChanged) {
        await tx.execute({
          sql: `UPDATE packaging_raw_materials
                SET category = ?, item_name = ?, unit_metric = ?, updated_by = ?, updated_at = datetime('now')
                WHERE LOWER(category) = LOWER(?) AND LOWER(item_name) = LOWER(?)`,
          args: [nextCategory, nextItemName, nextUnitMetric, req.user.id, current.category, current.item_name],
        });
      }

      await logAction({
        client: tx,
        userId: req.user.id,
        actionType: 'OUTBOUND_PRODUCT_UPDATE',
        description: `Updated outbound product ${nextCategory} / ${nextItemName}`
          + (renamed ? ` — renamed from ${current.category} / ${current.item_name}, applied to ${usage} packaging product${usage !== 1 ? 's' : ''}` : '')
          + (metricChanged ? ` — unit metric ${current.unit_metric} → ${nextUnitMetric}, applied to ${usage} packaging product${usage !== 1 ? 's' : ''}` : ''),
        entityType: 'outbound_product',
        entityId: id,
        changes,
      });
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    }

    res.json({ ...updated, products_using: usage });
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ message: 'This category + item name + unit metric is already in the Outbound Product List' });
    }
    next(err);
  }
}

// Soft delete only. A deactivated entry disappears from the onboarding
// dropdowns but the packaging products already created under it keep working,
// and reactivating restores the entry unchanged.
async function remove(req, res, next) {
  try {
    const { id } = req.params;
    const { rows: existing } = await db.execute({
      sql: 'SELECT id, category, item_name FROM outbound_products WHERE id = ?',
      args: [id],
    });
    if (!existing.length) return res.status(404).json({ message: 'Outbound product not found' });

    const { rows } = await db.execute({
      sql: `UPDATE outbound_products SET is_active = 0, updated_by = ?, updated_at = datetime('now')
            WHERE id = ? RETURNING id, category, item_name, unit_metric, receive_unit_metric, is_active, created_at, updated_at`,
      args: [req.user.id, id],
    });
    await logAction({
      userId: req.user.id,
      actionType: 'OUTBOUND_PRODUCT_DEACTIVATE',
      description: `Deactivated outbound product ${existing[0].category} / ${existing[0].item_name}`,
      entityType: 'outbound_product',
      entityId: id,
    });
    res.json(rows[0]);
  } catch (err) { next(err); }
}

module.exports = { list, create, update, remove };
