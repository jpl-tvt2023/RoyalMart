import api from './axios';

// Admin -> Purchase Config -> Stock Setup (migration 114) --
// /api/configurations/stock-setup, Purchase Config's own See / Edit. What
// Stocks -> Stock Status reads: which raw product each stickered Raw Material
// article counts as, and the minimum stock per item.

// { stock_date, raw_products: [{ id, name }], links, minimums } -- links carry
// raw_product_id / raw_product_name and, when unlinked, the server's
// suggested_raw_product_id; minimums carry section, kind, id, unit, in_stock,
// min_stock.
export async function getStockSetup() {
  const { data } = await api.get('/configurations/stock-setup');
  return data;
}

// links: [{ id, raw_product_id | null }] -- all or none. Returns { updated }.
export async function saveStockLinks(links) {
  const { data } = await api.patch('/configurations/stock-setup/links', { links });
  return data;
}

// { kind: 'raw' | 'article', id, min_stock } -- blank clears it.
export async function updateStockMinimum(body) {
  const { data } = await api.patch('/configurations/stock-setup/minimum', body);
  return data;
}
