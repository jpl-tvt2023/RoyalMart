// STOCK STATUS (migration 114, client 2026-12-20) -- the Stocks -> Stock Status
// page (/api/stock-status, the Procurement Status page key) and its settings on
// Admin -> Purchase Config -> Stock Setup (/api/configurations/stock-setup,
// the Purchase Config page key). The page itself is read-only.
//
// IN HAND -- the stock we held at the LATEST FINISHED count (T-1: today's
//   count is not finished until the evening, so the figures stay fixed all
//   day), set against what OPEN marketplace POs still need, and what is left
//   after them. "Open" is marketplace_pos.status = 'Open' -- not yet dispatched
//   -- which is not Procurement Status's "not marked ordered". Demand is the
//   procurement explosion: PO line -> vendor code -> SKU -> recipe.
//     raw        one row per raw product (the recipes' broad buckets, in
//                PIECES), its stock the sum of the articles linked to it
//                (packaging_raw_materials.raw_product_id), dozens x 12
//     packaging  one row per Packaging article, recipe and stock by id
//     barcode    one row per Barcode article, the same
//     others     every other article not linked to a raw product -- no recipe
//                names it, so only its minimum can flag it
//   Status is Short (the POs need more than we hold), Below minimum, or OK.
//   There is no overstock: the client asked for a minimum only.
//
// IN TRANSIT -- goods on the way, never added into In Hand, one tab each:
//   (stitching)        lots still at Processing, Stitching or Packing
//                      (stitching.controller.js#openLotsSummary)
//   (Purchase Orders)  outbound PO lines not yet fully received (RECEIVED_SQL)
//
// STOCK SETUP (client 2026-12-20: "not configurable there", "the linking part
//   should be on a separate page") -- which raw product each stickered Raw
//   Material article counts as, and the minimum per item. Purchase Config's
//   own See / Edit.
//
// Nothing here is stored but the links and the minimums. Stock, demand, what
// is left and the status are worked out on every read.

const db = require('../config/db');
const { logAction, diffFields } = require('../services/auditLog.service');
const { HELD_ON_DAY_CTES, IST_TODAY } = require('../services/stockCount.service');
const {
  STOCK_STATUS, STATUS_RANK, RAW_MATERIAL_CATEGORY,
  stockStatusOf, minStockError, normMinStock, toPieces, rawLinkError,
} = require('../services/stockStatus.service');
const { rawProductKeys, suggestRawProduct } = require('../services/rawProductLinks.service');
const { openLotsSummary } = require('./stitching.controller');
const { RECEIVED_SQL } = require('./outboundPOs.controller');
const { EPSILON } = require('../services/stitching.service');

// The page's section chips, in order.
const SECTIONS = ['raw', 'packaging', 'barcode', 'others'];
const BULK_LIMIT = 2000;

const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const articleLabel = (a) => (a.variant ? `${a.item_name} · ${a.variant}` : a.item_name);
const byLabel = (a, b) => String(a.label).localeCompare(String(b.label), undefined, { sensitivity: 'base', numeric: true });
const sectionOf = (category) => {
  const c = String(category || '').trim().toLowerCase();
  if (c === 'packaging') return 'packaging';
  if (c === 'barcode') return 'barcode';
  return 'others';
};
const listEnvelope = (rows) => ({ rows, total: rows.length, page: 1, page_size: rows.length });

// Open marketplace PO demand, one row per item per PO. `idSql` names the item
// column of the recipe joined as `req`. Mirrors procurement.controller.js's
// join, narrowed to status = 'Open'.
const DEMAND_SQL = (recipeSql, idSql) => `
  SELECT ${idSql} AS id, po.po_id, po.vendor, po.po_date, SUM(l.qty * req.qty) AS qty
    FROM marketplace_pos po
    JOIN marketplace_po_lines l    ON l.po_id = po.po_id
    JOIN product_vendor_codes pvc  ON pvc.vendor = po.vendor AND pvc.vendor_item_code = l.item_code
    JOIN products p                ON p.id = pvc.product_id
    JOIN ${recipeSql} req          ON req.product_id = p.id
   WHERE po.status = 'Open'
   GROUP BY ${idSql}, po.po_id`;

const ARTICLE_RECIPES = `(SELECT product_id, packaging_raw_material_id, qty FROM product_packaging_requirements
                          UNION ALL
                          SELECT product_id, packaging_raw_material_id, qty FROM product_barcode_requirements)`;

// The words that decode a raw product's short name: the descriptions of the
// SKUs whose recipe holds only it (rawProductLinks.service.js).
const SKU_DESCRIPTIONS_SQL = `
  SELECT r.raw_product_id AS id, p.description FROM product_requirements r
    JOIN products p ON p.id = r.product_id
   WHERE r.product_id IN (SELECT product_id FROM product_requirements GROUP BY product_id HAVING COUNT(*) = 1)
     AND p.description IS NOT NULL`;

// The latest finished count day (T-1) -- null when there has never been one --
// and today, both IST.
async function stockDate() {
  const { rows } = await db.execute(
    `SELECT MAX(count_date) AS d, ${IST_TODAY} AS today FROM stock_counts WHERE count_date < ${IST_TODAY}`
  );
  return { day: rows[0]?.d || null, today: rows[0]?.today || null };
}

// article_id -> { packs, qty } held on day D, by the gap rule (Stock Value's
// past-day figure): a pack missed on D but scanned since still counts on D, a
// pack first scanned after D does not.
async function heldOn(day) {
  const held = new Map();
  if (!day) return held;
  const { rows } = await db.execute({
    sql: `WITH ${HELD_ON_DAY_CTES}
          SELECT article_id, COUNT(*) AS packs, SUM(pack_size) AS qty FROM packs GROUP BY article_id`,
    args: [day, day],
  });
  for (const r of rows) held.set(Number(r.article_id), { packs: Number(r.packs) || 0, qty: Number(r.qty) || 0 });
  return held;
}

function groupDemand(rows) {
  const byId = new Map();
  for (const r of rows) {
    const id = Number(r.id);
    if (!byId.has(id)) byId.set(id, { total: 0, pos: [] });
    const g = byId.get(id);
    const qty = Number(r.qty) || 0;
    g.total += qty;
    g.pos.push({ po_id: r.po_id, vendor: r.vendor, po_date: r.po_date, qty });
  }
  for (const g of byId.values()) g.pos.sort((a, b) => String(a.po_date || '').localeCompare(String(b.po_date || '')));
  return byId;
}

function finishRow(row) {
  const after = round3(row.in_stock - row.demand);
  return { ...row, in_stock: round3(row.in_stock), demand: round3(row.demand), after, status: stockStatusOf(after, row.min_stock) };
}

function byNeed(a, b) {
  const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (rank) return rank;
  if (a.status !== STOCK_STATUS.OK) {
    const gap = (a.after - (a.min_stock || 0)) - (b.after - (b.min_stock || 0));
    if (Math.abs(gap) > EPSILON) return gap;
  }
  return byLabel(a, b);
}

// Everything In Hand and Stock Setup are built from -- one read of each table,
// so the two can never disagree about which items exist or what is held.
//   rows      In Hand's rows: every raw product, and every article not linked
//             to one that was ever stickered, is in a recipe, has open demand
//             or has a minimum -- with stock, demand, after and status
//   linkable  every Raw Material article that may count as a raw product
//             (rawLinkError), with its stock, its link and whether it was
//             ever stickered
async function loadStockItems() {
  const { day, today } = await stockDate();
  const [held, articlesRes, rawRes, rawDemandRes, articleDemandRes, recipeRes, stickeredRes, openRes, unmappedRes] = await Promise.all([
    heldOn(day),
    db.execute('SELECT id, category, item_name, variant, unit_metric, raw_product_id, min_stock FROM packaging_raw_materials'),
    db.execute('SELECT id, name, min_stock FROM raw_products ORDER BY name COLLATE NOCASE'),
    db.execute(DEMAND_SQL('product_requirements', 'req.raw_product_id')),
    db.execute(DEMAND_SQL(ARTICLE_RECIPES, 'req.packaging_raw_material_id')),
    db.execute(`SELECT packaging_raw_material_id AS id FROM product_packaging_requirements
                UNION SELECT packaging_raw_material_id FROM product_barcode_requirements`),
    db.execute('SELECT DISTINCT article_id AS id FROM label_batches WHERE generated_at IS NOT NULL'),
    db.execute("SELECT COUNT(*) AS n FROM marketplace_pos WHERE status = 'Open'"),
    // An Open PO line with no vendor-code mapping explodes into nothing, so
    // its demand is missing from every row. Said out loud, like Procurement.
    db.execute(`SELECT l.po_id, po.vendor, l.item_code, l.item_desc, l.qty
                  FROM marketplace_pos po JOIN marketplace_po_lines l ON l.po_id = po.po_id
                  LEFT JOIN product_vendor_codes pvc ON pvc.vendor = po.vendor AND pvc.vendor_item_code = l.item_code
                 WHERE po.status = 'Open' AND pvc.id IS NULL
                 ORDER BY l.po_id, l.line_no`),
  ]);

  const rawDemand = groupDemand(rawDemandRes.rows);
  const articleDemand = groupDemand(articleDemandRes.rows);
  const inRecipe = new Set(recipeRes.rows.map(r => Number(r.id)));
  const stickered = new Set(stickeredRes.rows.map(r => Number(r.id)));
  const rawProducts = rawRes.rows.map(r => ({ id: Number(r.id), name: r.name, min_stock: r.min_stock == null ? null : Number(r.min_stock) }));
  const rawById = new Map(rawProducts.map(r => [r.id, r]));

  const articles = articlesRes.rows.map(a => ({
    id: Number(a.id), category: a.category, item_name: a.item_name, variant: a.variant || null,
    unit_metric: a.unit_metric, raw_product_id: a.raw_product_id == null ? null : Number(a.raw_product_id),
    min_stock: a.min_stock == null ? null : Number(a.min_stock),
  }));
  const stockOf = (id) => held.get(id) || { packs: 0, qty: 0 };
  const isLinked = (a) => a.raw_product_id != null && rawById.has(a.raw_product_id);

  const rows = [];

  // Raw material: one row per raw product, stock from its linked articles.
  const linkedTo = new Map();
  for (const a of articles) {
    if (!isLinked(a)) continue;
    if (!linkedTo.has(a.raw_product_id)) linkedTo.set(a.raw_product_id, []);
    linkedTo.get(a.raw_product_id).push(a);
  }
  for (const rp of rawProducts) {
    const linked = (linkedTo.get(rp.id) || []).map(a => {
      const s = stockOf(a.id);
      return { id: a.id, label: articleLabel(a), unit_metric: a.unit_metric, packs: s.packs, qty: round3(s.qty), pieces: toPieces(s.qty, a.unit_metric) || 0 };
    }).sort((x, y) => y.pieces - x.pieces || x.label.localeCompare(y.label));
    const demand = rawDemand.get(rp.id) || { total: 0, pos: [] };
    rows.push(finishRow({
      section: 'raw', kind: 'raw', id: rp.id, label: rp.name, unit: 'pcs',
      packs: linked.reduce((s, a) => s + a.packs, 0),
      in_stock: linked.reduce((s, a) => s + a.pieces, 0),
      demand: demand.total, min_stock: rp.min_stock,
      articles: linked, pos: demand.pos,
    }));
  }

  // Every other article, unless it counts as a raw product.
  const linkable = [];
  for (const a of articles) {
    const s = stockOf(a.id);
    if (!rawLinkError(a)) {
      linkable.push({
        ...a, label: articleLabel(a), packs: s.packs, qty: round3(s.qty), stickered: stickered.has(a.id),
        raw_product_name: isLinked(a) ? rawById.get(a.raw_product_id).name : null,
      });
    }
    if (isLinked(a)) continue;
    const demand = articleDemand.get(a.id) || { total: 0, pos: [] };
    const relevant = stickered.has(a.id) || inRecipe.has(a.id) || demand.total > 0 || a.min_stock != null || s.packs > 0;
    if (!relevant) continue;
    rows.push(finishRow({
      section: sectionOf(a.category), kind: 'article', id: a.id,
      category: a.category, item_name: a.item_name, variant: a.variant,
      label: articleLabel(a), unit: a.unit_metric,
      packs: s.packs, in_stock: s.qty, demand: demand.total, min_stock: a.min_stock, pos: demand.pos,
    }));
  }

  return {
    day, today, rows, linkable, rawProducts,
    openPoCount: Number(openRes.rows[0].n) || 0,
    unmapped: unmappedRes.rows,
  };
}

// GET /api/stock-status/in-hand -- the read-only page.
async function inHand(req, res, next) {
  try {
    const items = await loadStockItems();
    const rows = [...items.rows].sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || byNeed(a, b));
    res.json({
      stock_date: items.day,
      today: items.today,
      open_po_count: items.openPoCount,
      unmapped_line_count: items.unmapped.length,
      unmapped_samples: items.unmapped.slice(0, 50),
      raw_material_category: RAW_MATERIAL_CATEGORY,
      // Stickered Raw Material articles the recipes cannot see yet -- linked
      // on Admin -> Purchase Config -> Stock Setup.
      unlinked_count: items.linkable.filter(a => a.stickered && a.raw_product_name == null).length,
      rows,
    });
  } catch (err) { next(err); }
}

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
// Setup, Purchase Config view.
//   links     the Raw Material articles that may count as a raw product and
//             were ever stickered or are linked already -- unlinked first, each
//             with the server's best guess (rawProductLinks.service.js)
//   minimums  In Hand's items, each with its minimum
async function setupList(req, res, next) {
  try {
    const [items, { rows: descRows }] = await Promise.all([loadStockItems(), db.execute(SKU_DESCRIPTIONS_SQL)]);
    const described = new Map(items.rawProducts.map(r => [r.id, { id: r.id, name: r.name, descriptions: [] }]));
    for (const d of descRows) described.get(Number(d.id))?.descriptions.push(d.description);
    const keyed = rawProductKeys([...described.values()]);

    const links = items.linkable
      .filter(a => a.stickered || a.raw_product_name != null)
      .map(a => ({
        id: a.id, category: a.category, item_name: a.item_name, variant: a.variant, unit_metric: a.unit_metric,
        label: a.label, packs: a.packs, qty: a.qty,
        raw_product_id: a.raw_product_name != null ? a.raw_product_id : null,
        raw_product_name: a.raw_product_name,
        suggested_raw_product_id: a.raw_product_name == null ? suggestRawProduct(a, keyed) : null,
      }))
      .sort((x, y) => (x.raw_product_id == null ? 0 : 1) - (y.raw_product_id == null ? 0 : 1) || y.qty - x.qty || byLabel(x, y));

    const minimums = items.rows
      .map(r => ({
        section: r.section, kind: r.kind, id: r.id, label: r.label,
        category: r.kind === 'raw' ? null : r.category, unit: r.unit,
        packs: r.packs, in_stock: r.in_stock, min_stock: r.min_stock,
      }))
      .sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || byLabel(a, b));

    res.json({
      stock_date: items.day,
      raw_products: items.rawProducts.map(({ id, name }) => ({ id, name })),
      links,
      minimums,
    });
  } catch (err) { next(err); }
}

// PATCH /api/configurations/stock-setup/links { links: [{ id, raw_product_id|null }] }
// Which raw product each article counts as -- many at once, all or none, one
// audit row per article that actually changed. Purchase Config edit.
async function saveLinks(req, res, next) {
  try {
    const { links } = req.body || {};
    if (!Array.isArray(links) || links.length === 0) return res.status(400).json({ message: 'links must be a non-empty array' });
    if (links.length > BULK_LIMIT) return res.status(400).json({ message: `Too many rows; max ${BULK_LIMIT}` });

    const ids = links.map(l => Number(l?.id));
    if (ids.some(id => !Number.isInteger(id) || id <= 0)) return res.status(400).json({ message: 'Every link needs an article id' });
    if (new Set(ids).size !== ids.length) return res.status(400).json({ message: 'An article is listed twice' });

    const placeholders = ids.map(() => '?').join(',');
    const [{ rows: found }, { rows: rawProducts }] = await Promise.all([
      db.execute({ sql: `SELECT * FROM packaging_raw_materials WHERE id IN (${placeholders})`, args: ids }),
      db.execute('SELECT id, name FROM raw_products'),
    ]);
    const byId = new Map(found.map(a => [Number(a.id), a]));
    const rawName = new Map(rawProducts.map(rp => [Number(rp.id), rp.name]));

    const changes = [];
    for (const l of links) {
      const article = byId.get(Number(l.id));
      if (!article) return res.status(404).json({ message: 'An article in the list no longer exists' });
      const label = `${article.item_name}${article.variant ? ` · ${article.variant}` : ''}`;
      const raw = l.raw_product_id;
      const rawId = raw == null || String(raw).trim() === '' ? null : Number(raw);
      if (rawId != null) {
        if (!rawName.has(rawId)) return res.status(400).json({ message: `${label}: that raw product no longer exists` });
        const linkError = rawLinkError(article);
        if (linkError) return res.status(400).json({ message: `${label}: ${linkError}` });
      }
      if ((article.raw_product_id == null ? null : Number(article.raw_product_id)) !== rawId) changes.push({ article, rawId, label });
    }

    const tx = await db.transaction('write');
    try {
      for (const { article, rawId, label } of changes) {
        const { rows: [after] } = await tx.execute({
          sql: `UPDATE packaging_raw_materials SET raw_product_id = ?, updated_by = ?, updated_at = datetime('now')
                WHERE id = ? RETURNING *`,
          args: [rawId, req.user.id, article.id],
        });
        await logAction({
          client: tx,
          userId: req.user.id,
          actionType: 'PACKAGING_RAW_MATERIAL_RAW_LINK',
          description: rawId == null
            ? `${label} no longer counts as a raw product`
            : `${label} counts as raw product ${rawName.get(rawId)}`,
          entityType: 'packaging_raw_material',
          entityId: article.id,
          changes: diffFields(article, after, ['raw_product_id']),
        });
      }
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    }
    res.json({ updated: changes.length });
  } catch (err) { next(err); }
}

const MINIMUM_TARGETS = {
  raw: { table: 'raw_products', entityType: 'raw_product', name: (r) => r.name, unit: () => 'pcs' },
  article: {
    table: 'packaging_raw_materials', entityType: 'packaging_raw_material',
    name: (r) => `${r.category} / ${r.item_name}${r.variant ? ` / ${r.variant}` : ''}`,
    unit: (r) => r.unit_metric,
  },
};

// PATCH /api/configurations/stock-setup/minimum { kind: 'raw'|'article', id, min_stock }
// Blank clears it. Audited on the item itself, so its history shows the
// change. Purchase Config edit.
async function updateMinimum(req, res, next) {
  try {
    const { kind, id } = req.body || {};
    const target = MINIMUM_TARGETS[kind];
    if (!target) return res.status(400).json({ message: 'kind must be raw or article' });
    const itemId = Number(id);
    if (!Number.isInteger(itemId) || itemId <= 0) return res.status(400).json({ message: 'id is required' });
    const err = minStockError(req.body.min_stock);
    if (err) return res.status(400).json({ message: err });
    const minStock = normMinStock(req.body.min_stock);

    const { rows: existing } = await db.execute({ sql: `SELECT * FROM ${target.table} WHERE id = ?`, args: [itemId] });
    if (!existing.length) return res.status(404).json({ message: 'Item not found' });
    const before = existing[0];

    // A linked article is counted under its raw product, so that is where its
    // minimum belongs -- one of its own would never be read.
    if (kind === 'article' && before.raw_product_id != null) {
      const { rows: rp } = await db.execute({ sql: 'SELECT name FROM raw_products WHERE id = ?', args: [before.raw_product_id] });
      if (rp.length) return res.status(400).json({ message: `This article counts as ${rp[0].name} — set the minimum on ${rp[0].name} instead` });
    }

    const tx = await db.transaction('write');
    let after;
    try {
      ({ rows: [after] } = await tx.execute({
        sql: `UPDATE ${target.table} SET min_stock = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ? RETURNING *`,
        args: [minStock, req.user.id, itemId],
      }));
      await logAction({
        client: tx,
        userId: req.user.id,
        actionType: 'STOCK_MINIMUM_UPDATE',
        description: minStock == null
          ? `Cleared the stock minimum for ${target.name(before)}`
          : `Set the stock minimum for ${target.name(before)} to ${minStock} ${target.unit(before)}`,
        entityType: target.entityType,
        entityId: itemId,
        changes: diffFields(before, after, ['min_stock']),
      });
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    }
    res.json({ kind, id: itemId, min_stock: after.min_stock == null ? null : Number(after.min_stock) });
  } catch (err) { next(err); }
}

module.exports = {
  inHand, inTransitStitching, inTransitPurchaseOrders,
  setupList, saveLinks, updateMinimum,
};
