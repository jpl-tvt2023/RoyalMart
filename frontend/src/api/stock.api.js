import api from './axios';

// Stock from the daily counts (migrations 102, 103) -- /api/stock, portal
// login. One count per IST day, finished at midnight -- nothing to reopen.
// Current Stock page: the summary (never keys). Stock Value page: stock per
// warehouse and article -- rupees for Admin/Owner only (the server strips them
// for everyone else). Admin/Owner only: the sticker list with keys.

export async function getStockSummary(params) {
  const { data } = await api.get('/stock/summary', { params });
  return data;
}

// ADMIN/OWNER: the packs behind the Current stock figures, one row per sticker
// WITH its key (In stock, Went Out on the last count -- never a sticker not
// yet scanned) -- for the Current stock XLSX download. params: { floor_id?, vendor_id? }; no
// page params = every row.
export async function listStockStickers(params) {
  const { data } = await api.get('/stock/keys', { params });
  return data;
}

// Stock per warehouse and article (109). No date = live (today); a past count
// day = the packs held that day -- a pack missed on the day but seen before and
// after it counts (2026-12-20) -- at that day's rates. `days` lists the
// finished count days. Admin/Owner get rates, values and totals
// (`priced: true`); anyone else packs and quantity only (`priced: false`).
export async function getStockValue(params) {
  const { data } = await api.get('/stock/value', { params });
  return data;
}
