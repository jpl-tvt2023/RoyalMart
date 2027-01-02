import api from './axios';

// The Stock page (/api/stock): one list of articles with their floors, from the
// daily counts. No date = live (the last finished count plus today's scans); a
// past count day = what was held that day.
// -> { date, today, live, days, last_count, scanned_today, sees: { past, need,
//      value }, rows, warehouses, ... }. `sees` is what this person may have:
//      past days, need / after / status (live only), rupees (Admin/Owner). The
//      server leaves the rest out. Never a sticker key.
export async function getStock(params) {
  const { data } = await api.get('/stock', { params });
  return data;
}

// In transit, never added into stock. Whoever sees Procurement Status.
// Stitching: lots still at Processing / Stitching / Packing.
export async function getInTransitStitching() {
  const { data } = await api.get('/stock-status/in-transit/stitching');
  return data;
}

// Supplier orders (outbound PO lines) not yet fully received.
export async function getInTransitPurchaseOrders() {
  const { data } = await api.get('/stock-status/in-transit/purchase-orders');
  return data;
}
