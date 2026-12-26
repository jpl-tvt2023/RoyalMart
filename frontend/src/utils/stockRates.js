// The stock rate card (migration 109): rupees per article unit, set by an
// Admin as often as daily, every change kept and dated.
//
// No decimal limit (client, 2026-12-22): a rate is kept, shown and used
// exactly as typed -- 0.0825 per pc is 0.0825, never 0.08 or 0.083.
//
// MIRROR of backend/src/services/stockRates.service.js -- the server enforces,
// this gives the single-rate form instant feedback, and both reject the same
// input with the SAME message. Change one side, change the other: backend
// tests/stockValue.test.js and src/utils/__tests__/stockRates.test.js assert
// the same strings. (RATE_IN_FORCE is server-only SQL.)

export const RATE_MAX = 10000000;

const isBlank = (v) => v == null || String(v).trim() === '';

// null when the rate is fine, else the message.
export function rateError(value) {
  if (isBlank(value)) return 'Rate is required';
  const n = Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return 'Rate must be a number >= 0';
  if (n > RATE_MAX) return `Rate cannot be more than ${RATE_MAX}`;
  return null;
}

// ---- Client-only helpers (no backend twin) ---------------------------------

// An AMOUNT in rupees (a stock value, a total), Indian grouping, paise only
// when there are any: ₹1,23,456 / ₹12.50. Rounded to paise for the eye only --
// the server's figure is exact.
export const rupees = (n) => (n == null
  ? '—'
  : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`);

// How many decimals a number has as written -- the shortest form that reads
// back as the same number, i.e. what was typed. Handles exponent form
// (1.5e-7 has 8). Capped at 20, toLocaleString's limit.
function decimalsOf(n) {
  const [mantissa, exp] = String(Math.abs(n)).split('e');
  const frac = (mantissa.split('.')[1] || '').length;
  return Math.min(20, Math.max(0, frac - Number(exp || 0)));
}

// A RATE in rupees, exactly as stored -- never rounded: every decimal it has,
// at least two when it has any, Indian grouping. ₹250 / ₹12.50 / ₹12.345 /
// ₹0.0825.
export const rateRupees = (n) => {
  if (n == null) return '—';
  const d = decimalsOf(Number(n));
  const digits = d === 0 ? 0 : Math.max(2, d);
  return `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};

// "₹250 / doz", "₹0.0825 / pc"
export const rateLabel = (rate, unit) => (rate == null ? '—' : `${rateRupees(rate)}${unit ? ` / ${unit}` : ''}`);
