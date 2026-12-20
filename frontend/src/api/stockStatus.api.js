import api from './axios';

// Stocks -> Stock Status (migration 114) -- /api/stock-status, the Procurement
// Status page key.
//
// In Hand: the stock held at the latest FINISHED count (T-1) against what Open
// marketplace POs still need. { stock_date, today, open_po_count,
// unmapped_line_count, unmapped_samples, raw_products, rows, unlinked } -- rows
// carry section raw | packaging | barcode | others, in_stock, demand, after,
// min_stock, status, and the POs (and, for a raw product, the linked articles)
// behind them.
export async function getInHand() {
  const { data } = await api.get('/stock-status/in-hand');
  return data;
}

// In Transit: lots still at Processing / Stitching / Packing, and outbound PO
// lines not yet fully received. { stitching, on_order }.
export async function getInTransit() {
  const { data } = await api.get('/stock-status/in-transit');
  return data;
}

// { kind: 'raw' | 'article', id, min_stock } -- blank clears it. Procurement
// Status edit.
export async function updateMinimum(body) {
  const { data } = await api.patch('/stock-status/minimum', body);
  return data;
}
