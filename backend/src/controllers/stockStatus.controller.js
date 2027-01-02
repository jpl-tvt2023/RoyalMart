// What sits beside the Stock page (stock.controller.js), migration 114.
//
// IN TRANSIT -- goods on the way, never added into stock, one list each
//   (/api/stock-status/in-transit, the Procurement Status page key):
//   (stitching)        lots still at Processing, Stitching or Packing
//                      (stitching.controller.js#openLotsSummary)
//   (Purchase Orders)  outbound PO lines not yet fully received (RECEIVED_SQL)
//
// STOCK SETUP (client 2026-12-20: "not configurable there", "the linking part
//   should be on a separate page") -- one table of articles (2026-12-21:
//   "minimums should not be a separate tab"): which raw product each Raw
//   Material article counts as, and each article's minimum, in its own unit.
//   A raw product has no minimum of its own any more -- raw_products.min_stock
//   (114) is not read -- it is its articles', added up in pieces. Purchase
//   Config's own See / Edit.
//
// Nothing here is stored but the links and the minimums.

const db = require('../config/db');
const { logAction, diffFields } = require('../services/auditLog.service');
const { recentCounts, stockOn } = require('../services/stockDaily.service');
const { SECTIONS, articleLabel, byLabel, loadArticles } = require('../services/stockArticles.service');
const { minStockError, normMinStock, rawLinkError } = require('../services/stockStatus.service');
const { rawProductKeys, suggestRawProduct } = require('../services/rawProductLinks.service');
const { openLotsSummary } = require('./stitching.controller');
const { RECEIVED_SQL } = require('./outboundPOs.controller');
const { EPSILON } = require('../services/stitching.service');

const BULK_LIMIT = 2000;

const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const isBlank = (v) => v == null || String(v).trim() === '';
const listEnvelope = (rows) => ({ rows, total: rows.length, page: 1, page_size: rows.length });

// The words that decode a raw product's short name: the descriptions of the
// SKUs whose recipe holds only it (rawProductLinks.service.js).
const SKU_DESCRIPTIONS_SQL = `
  SELECT r.raw_product_id AS id, p.description FROM product_requirements r
    JOIN products p ON p.id = r.product_id
   WHERE r.product_id IN (SELECT product_id FROM product_requirements GROUP BY product_id HAVING COUNT(*) = 1)
     AND p.description IS NOT NULL`;

// GET /api/stock-status/in-transit/stitching -- lots still at Processing,
// Stitching or Packing with a balance to send on.
async function inTransitStitching(req, res, next) {
  try {
    res.json(listEnvelope(await openLotsSummary()));
  } catch (err) { next(err); }
}

// GET /api/stock-status/in-transit/purchase-orders -- outbound PO lines not
// yet fully received, in the line's own unit.
async function inTransitPurchaseOrders(req, res, next) {
  try {
    const { rows: lines } = await db.execute(`
      SELECT * FROM (
        SELECT l.id AS line_id, p.id AS po_id, p.po_date, p.status AS po_status,
               (p.approved_by IS NOT NULL) AS approved, v.name AS vendor_name,
               l.category, l.item_name, l.variant, l.unit_metric,
               l.qty, COALESCE(l.short, 0) AS short, ${RECEIVED_SQL} AS received
          FROM outbound_po_lines l
          JOIN outbound_pos p     ON p.id = l.po_id
          JOIN outbound_vendors v ON v.id = p.vendor_id
         WHERE l.deleted_at IS NULL AND p.status <> 'Deleted'
      ) WHERE qty - received - short > ${EPSILON}
      ORDER BY po_date, po_id, item_name COLLATE NOCASE`);
    res.json(listEnvelope(lines.map(l => ({
      line_id: Number(l.line_id), po_id: Number(l.po_id), po_date: l.po_date, po_status: l.po_status,
      approved: Boolean(Number(l.approved)), vendor_name: l.vendor_name,
      category: l.category, item_name: l.item_name, variant: l.variant || null, unit_metric: l.unit_metric,
      ordered: round3(l.qty), received: round3(l.received), short: round3(l.short),
      pending: round3(Number(l.qty) - Number(l.received) - Number(l.short)),
    }))));
  } catch (err) { next(err); }
}

// GET /api/configurations/stock-setup -- Admin -> Purchase Config -> Stock
// Setup, Purchase Config view. One row per article ever stickered, in a recipe,
// in stock or with a minimum, or that
// is linked, in sections by its category: which raw product it counts as --
// with the server's best guess while it is unlinked and may link
// (rawProductLinks.service.js) -- and its minimum, in its own unit. Raw
// Material reads unlinked first, most stock first, the rest by name.
async function setupList(req, res, next) {
  try {
    const { latest } = await recentCounts(db);
    const [{ articles, rawProducts }, held, { rows: namedRows }, { rows: descRows }] = await Promise.all([
      loadArticles(),
      latest ? stockOn(db, latest.id) : [],
      // Ever stickered, or named by a recipe: worth a row even at no stock.
      db.execute(`SELECT article_id AS id FROM label_batches WHERE generated_at IS NOT NULL
                  UNION SELECT packaging_raw_material_id FROM product_packaging_requirements
                  UNION SELECT packaging_raw_material_id FROM product_barcode_requirements`),
      db.execute(SKU_DESCRIPTIONS_SQL),
    ]);
    const stock = new Map();
    for (const h of held) {
      const s = stock.get(h.article_id) || { packs: 0, qty: 0 };
      stock.set(h.article_id, { packs: s.packs + h.packs, qty: s.qty + h.qty });
    }
    const named = new Set(namedRows.map(r => Number(r.id)));
    const described = new Map(rawProducts.map(r => [r.id, { id: r.id, name: r.name, descriptions: [] }]));
    for (const d of descRows) described.get(Number(d.id))?.descriptions.push(d.description);
    const keyed = rawProductKeys([...described.values()]);

    const needsLink = (r) => (r.linkable && r.raw_product_id == null ? 0 : 1);
    const rows = articles
      .filter(a => named.has(a.id) || a.min_stock != null || a.raw_product_id != null || stock.has(a.id))
      .map(a => {
        const { packs, qty } = stock.get(a.id) || { packs: 0, qty: 0 };
        const linkable = !rawLinkError(a);
        return {
          id: a.id, section: a.section,
          category: a.category, item_name: a.item_name, variant: a.variant, unit_metric: a.unit_metric,
          label: a.label, packs, qty: round3(qty),
          linkable,
          raw_product_id: a.raw_product_id,
          raw_product_name: a.raw_product_name,
          suggested_raw_product_id: linkable && a.raw_product_id == null ? suggestRawProduct(a, keyed) : null,
          min_stock: a.min_stock,
        };
      })
      .sort((x, y) => SECTIONS.indexOf(x.section) - SECTIONS.indexOf(y.section)
        || (x.section === 'raw' ? needsLink(x) - needsLink(y) || y.qty - x.qty : 0)
        || byLabel(x, y));

    res.json({ stock_date: latest?.count_date ?? null, raw_products: rawProducts, rows });
  } catch (err) { next(err); }
}

// PATCH /api/configurations/stock-setup { rows: [{ id, raw_product_id?, min_stock? }] }
// Stock Setup's one Save: which raw product each article counts as, and its
// minimum (in its own unit, blank for none) -- many at once, all or none. A
// field left out is left alone, only what changed is written, and each change
// is one audit row on the article. Purchase Config edit.
async function saveSetup(req, res, next) {
  try {
    const { rows: input } = req.body || {};
    if (!Array.isArray(input) || input.length === 0) return res.status(400).json({ message: 'rows must be a non-empty array' });
    if (input.length > BULK_LIMIT) return res.status(400).json({ message: `Too many rows; max ${BULK_LIMIT}` });

    const ids = input.map(r => Number(r?.id));
    if (ids.some(id => !Number.isInteger(id) || id <= 0)) return res.status(400).json({ message: 'Every row needs an article id' });
    if (new Set(ids).size !== ids.length) return res.status(400).json({ message: 'An article is listed twice' });

    const placeholders = ids.map(() => '?').join(',');
    const [{ rows: found }, { rows: rawProducts }] = await Promise.all([
      db.execute({ sql: `SELECT * FROM packaging_raw_materials WHERE id IN (${placeholders})`, args: ids }),
      db.execute('SELECT id, name FROM raw_products'),
    ]);
    const byId = new Map(found.map(a => [Number(a.id), a]));
    const rawName = new Map(rawProducts.map(rp => [Number(rp.id), rp.name]));

    // Every row is checked before anything is written. A field is checked only
    // when it changes, so a row saved for its minimum never trips over a link
    // it already had.
    const changes = [];
    for (const r of input) {
      const article = byId.get(Number(r.id));
      if (!article) return res.status(404).json({ message: 'An article in the list no longer exists' });
      const label = articleLabel(article);
      const change = { article, label };

      if ('raw_product_id' in r) {
        const rawId = isBlank(r.raw_product_id) ? null : Number(r.raw_product_id);
        if ((article.raw_product_id == null ? null : Number(article.raw_product_id)) !== rawId) {
          if (rawId != null) {
            if (!rawName.has(rawId)) return res.status(400).json({ message: `${label}: that raw product no longer exists` });
            const linkError = rawLinkError(article);
            if (linkError) return res.status(400).json({ message: `${label}: ${linkError}` });
          }
          change.link = { rawId };
        }
      }

      if ('min_stock' in r) {
        const minError = minStockError(r.min_stock);
        if (minError) return res.status(400).json({ message: `${label}: ${minError}` });
        const min = normMinStock(r.min_stock);
        if ((article.min_stock == null ? null : Number(article.min_stock)) !== min) change.minimum = { min };
      }

      if (change.link || change.minimum) changes.push(change);
    }

    const tx = await db.transaction('write');
    try {
      for (const { article, label, link, minimum } of changes) {
        const sets = [];
        const args = [];
        if (link) { sets.push('raw_product_id = ?'); args.push(link.rawId); }
        if (minimum) { sets.push('min_stock = ?'); args.push(minimum.min); }
        const { rows: [after] } = await tx.execute({
          sql: `UPDATE packaging_raw_materials SET ${sets.join(', ')}, updated_by = ?, updated_at = datetime('now')
                WHERE id = ? RETURNING *`,
          args: [...args, req.user.id, article.id],
        });
        if (link) {
          await logAction({
            client: tx,
            userId: req.user.id,
            actionType: 'PACKAGING_RAW_MATERIAL_RAW_LINK',
            description: link.rawId == null
              ? `${label} no longer counts as a raw product`
              : `${label} counts as raw product ${rawName.get(link.rawId)}`,
            entityType: 'packaging_raw_material',
            entityId: article.id,
            changes: diffFields(article, after, ['raw_product_id']),
          });
        }
        if (minimum) {
          const name = `${article.category} / ${article.item_name}${article.variant ? ` / ${article.variant}` : ''}`;
          await logAction({
            client: tx,
            userId: req.user.id,
            actionType: 'STOCK_MINIMUM_UPDATE',
            description: minimum.min == null
              ? `Cleared the stock minimum for ${name}`
              : `Set the stock minimum for ${name} to ${minimum.min} ${article.unit_metric}`,
            entityType: 'packaging_raw_material',
            entityId: article.id,
            changes: diffFields(article, after, ['min_stock']),
          });
        }
      }
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    }
    res.json({ updated: changes.length });
  } catch (err) { next(err); }
}

module.exports = {
  inTransitStitching, inTransitPurchaseOrders,
  setupList, saveSetup,
};
