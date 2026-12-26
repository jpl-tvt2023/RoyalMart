import api from './axios';

// Admin -> Purchase Config -> Stock Setup (migration 114) --
// /api/configurations/stock-setup, Purchase Config's own See / Edit. What
// Stocks -> Stock Status reads, as one table of articles: which raw product
// each Raw Material article counts as, and each article's minimum, in its own
// unit (a raw product's minimum is its linked articles', added up).

// { stock_date, raw_products: [{ id, name }], rows } -- one row per article:
// section, label, category, unit_metric, packs / qty (the last finished
// count), linkable, raw_product_id / raw_product_name, suggested_raw_product_id
// (unlinked and linkable only) and min_stock.
export async function getStockSetup() {
  const { data } = await api.get('/configurations/stock-setup');
  return data;
}

// rows: [{ id, raw_product_id?, min_stock? }] -- only what changed; a field
// left out is left alone. All or none. Returns { updated }.
export async function saveStockSetup(rows) {
  const { data } = await api.patch('/configurations/stock-setup', { rows });
  return data;
}
