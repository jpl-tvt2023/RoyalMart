const db = require('../config/db');
const { RAW_MATERIAL_CATEGORY } = require('./stockStatus.service');

// The articles stock is counted in, and the raw products some of them count as
// -- shared by the Stock page and Stock Setup, so the two can never disagree
// about which items exist, what they are called or where they are listed.

// The Stock page's sections, in order.
const SECTIONS = ['raw', 'packaging', 'barcode', 'others'];

const articleLabel = (a) => (a.variant ? `${a.item_name} · ${a.variant}` : a.item_name);
const byLabel = (a, b) => String(a.label).localeCompare(String(b.label), undefined, { sensitivity: 'base', numeric: true });

// An article's section is its own category's.
function sectionOf(category) {
  const c = String(category || '').trim().toLowerCase();
  if (c === RAW_MATERIAL_CATEGORY.toLowerCase()) return 'raw';
  return c === 'packaging' || c === 'barcode' ? c : 'others';
}

async function loadArticles() {
  const [articlesRes, rawRes] = await Promise.all([
    db.execute('SELECT id, category, item_name, variant, unit_metric, raw_product_id, min_stock FROM packaging_raw_materials'),
    db.execute('SELECT id, name FROM raw_products ORDER BY name COLLATE NOCASE'),
  ]);
  const rawProducts = rawRes.rows.map((r) => ({ id: Number(r.id), name: r.name }));
  const rawName = new Map(rawProducts.map((r) => [r.id, r.name]));
  const articles = articlesRes.rows.map((a) => {
    const rawId = a.raw_product_id == null ? null : Number(a.raw_product_id);
    const linked = rawName.has(rawId);
    return {
      id: Number(a.id),
      category: a.category,
      item_name: a.item_name,
      variant: a.variant || null,
      unit_metric: a.unit_metric,
      label: articleLabel(a),
      section: sectionOf(a.category),
      raw_product_id: linked ? rawId : null,
      raw_product_name: linked ? rawName.get(rawId) : null,
      min_stock: a.min_stock == null ? null : Number(a.min_stock),
    };
  });
  return { articles, rawProducts };
}

module.exports = { SECTIONS, articleLabel, byLabel, sectionOf, loadArticles };
