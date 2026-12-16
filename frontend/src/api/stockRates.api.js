import api from './axios';

// The stock rate card (migration 109) -- Admin/Owner only, enforced
// server-side. Rupees per article unit, every upload kept and dated.

// Every stickered or rated article with the rate in force today.
export async function listStockRates() {
  const { data } = await api.get('/stock-rates');
  return data;
}

// One article's dated rates, newest first.
export async function getStockRateHistory(articleId) {
  const { data } = await api.get(`/stock-rates/${articleId}/history`);
  return data;
}

// The XLSX upload: rows of { category, item_name, variant, unit_metric, rate },
// effective on `effectiveDate` (blank = today). Returns { inserted, updated,
// skipped: [{ row, reason }], effective_date }.
export async function uploadStockRates(rows, effectiveDate) {
  const { data } = await api.post('/stock-rates/bulk', { rows, effective_date: effectiveDate || undefined });
  return data;
}

// One rate by hand.
export async function setStockRate(articleId, rate, effectiveDate) {
  const { data } = await api.put(`/stock-rates/${articleId}`, { rate, effective_date: effectiveDate || undefined });
  return data;
}
