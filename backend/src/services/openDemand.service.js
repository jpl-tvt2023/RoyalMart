const db = require('../config/db');

// What OPEN marketplace POs still need: PO line -> vendor code -> SKU -> recipe.
// "Open" is marketplace_pos.status = 'Open' -- not yet dispatched -- which is
// not Procurement Status's "not marked ordered".
//
// The open POs are read once, lines and SKUs together, and the recipes (a few
// hundred rows) once; the multiplying is done here. In SQL the same answer took
// three queries that each walked every PO line ever entered.
//
//   raw, articles      id -> { total, pos: [{ po_id, vendor, po_date, qty }] },
//                      oldest PO first: pieces of a raw product, and an
//                      article's own unit
//   open_po_count
//   unmapped           lines whose item code no SKU has. They explode into
//                      nothing, so their demand is in no figure -- said out loud
async function openDemand() {
  const [lines, recipes] = await Promise.all([
    db.execute(`
      SELECT po.po_id, po.vendor, po.po_date, l.po_id AS line_po_id, l.item_code, l.item_desc, l.qty, pvc.product_id
        FROM marketplace_pos po
        LEFT JOIN marketplace_po_lines l   ON l.po_id = po.po_id
        LEFT JOIN product_vendor_codes pvc ON pvc.vendor = po.vendor AND pvc.vendor_item_code = l.item_code
       WHERE po.status = 'Open'
       ORDER BY po.po_id, l.line_no`),
    db.execute(`
      SELECT 'raw' AS kind, product_id, raw_product_id AS item_id, qty FROM product_requirements
      UNION ALL
      SELECT 'article', product_id, packaging_raw_material_id, qty FROM product_packaging_requirements
      UNION ALL
      SELECT 'article', product_id, packaging_raw_material_id, qty FROM product_barcode_requirements`),
  ]);

  const recipeOf = new Map();
  for (const r of recipes.rows) {
    const id = Number(r.product_id);
    if (!recipeOf.has(id)) recipeOf.set(id, []);
    recipeOf.get(id).push({ kind: r.kind, itemId: Number(r.item_id), qty: Number(r.qty) || 0 });
  }

  const pos = new Set();
  const unmapped = [];
  const found = { raw: new Map(), article: new Map() }; // item id -> po_id -> { po, qty }
  for (const l of lines.rows) {
    pos.add(l.po_id);
    if (l.line_po_id == null) continue; // a PO with no lines
    if (l.product_id == null) {
      unmapped.push({ po_id: l.po_id, vendor: l.vendor, item_code: l.item_code, item_desc: l.item_desc, qty: l.qty });
      continue;
    }
    for (const need of recipeOf.get(Number(l.product_id)) || []) {
      const items = found[need.kind];
      if (!items.has(need.itemId)) items.set(need.itemId, new Map());
      const byPo = items.get(need.itemId);
      if (!byPo.has(l.po_id)) byPo.set(l.po_id, { po_id: l.po_id, vendor: l.vendor, po_date: l.po_date, qty: 0 });
      byPo.get(l.po_id).qty += (Number(l.qty) || 0) * need.qty;
    }
  }

  const totals = (items) => new Map([...items].map(([id, byPo]) => {
    const list = [...byPo.values()].sort((a, b) => String(a.po_date || '').localeCompare(String(b.po_date || '')));
    return [id, { total: list.reduce((n, p) => n + p.qty, 0), pos: list }];
  }));
  return { raw: totals(found.raw), articles: totals(found.article), open_po_count: pos.size, unmapped };
}

module.exports = { openDemand };
