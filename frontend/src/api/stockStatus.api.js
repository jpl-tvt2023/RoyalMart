import api from './axios';

// Stocks -> Stock Status (migration 114) -- /api/stock-status, the Procurement
// Status page key. Read-only: which raw product an article counts as, and the
// minimums, are set on Admin -> Purchase Config -> Stock Setup
// (stockSetup.api.js).
//
// In Hand: the stock held at the latest FINISHED count (T-1) against what Open
// marketplace POs still need. { stock_date, today, open_po_count,
// unmapped_line_count, unmapped_samples, unlinked_count, rows } -- rows carry
// section raw | packaging | barcode | others, in_stock, demand, after,
// min_stock, status, and the POs (and, for a raw product, the linked articles)
// behind them.
export async function getInHand() {
  const { data } = await api.get('/stock-status/in-hand');
  return data;
}

// In Transit (stitching): lots still at Processing / Stitching / Packing.
// { rows, total, page, page_size }.
export async function getInTransitStitching() {
  const { data } = await api.get('/stock-status/in-transit/stitching');
  return data;
}

// In Transit (Purchase Orders): outbound PO lines not yet fully received.
// { rows, total, page, page_size }.
export async function getInTransitPurchaseOrders() {
  const { data } = await api.get('/stock-status/in-transit/purchase-orders');
  return data;
}
