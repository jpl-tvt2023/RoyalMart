import api from './axios';

// The stock rate card (migration 109) -- Admin/Owner only, enforced
// server-side. Rupees per article unit, every change kept and dated. A rate
// takes effect when it is saved (today, IST) -- there is no date to send.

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
// effective today. Returns { inserted, updated, skipped: [{ row, reason }],
// effective_date }.
export async function uploadStockRates(rows) {
  const { data } = await api.post('/stock-rates/bulk', { rows });
  return data;
}

// One rate by hand, effective today.
export async function setStockRate(articleId, rate) {
  const { data } = await api.put(`/stock-rates/${articleId}`, { rate });
  return data;
}
