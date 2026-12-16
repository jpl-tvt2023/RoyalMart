// The stock rate card (migration 109): rupees per article unit, uploaded by an
// Admin as often as daily, every upload kept and dated.
//
// MIRROR of backend/src/services/stockRates.service.js -- the server enforces,
// this gives the single-rate form instant feedback, and both reject the same
// input with the SAME message. Change one side, change the other: backend
// tests/stockValue.test.js and src/utils/__tests__/stockRates.test.js assert
// the same strings. (RATE_IN_FORCE is server-only SQL.)

export const RATE_DECIMALS = 3;
export const RATE_MAX = 10000000;

const isBlank = (v) => v == null || String(v).trim() === '';

const tooManyDecimals = (n) =>
  Math.abs(Math.round(n * 10 ** RATE_DECIMALS) - n * 10 ** RATE_DECIMALS) > 1e-6;

// null when the rate is fine, else the message.
export function rateError(value) {
  if (isBlank(value)) return 'Rate is required';
  const n = Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return 'Rate must be a number >= 0';
  if (n > RATE_MAX) return `Rate cannot be more than ${RATE_MAX}`;
  if (tooManyDecimals(n)) return `Rate can have at most ${RATE_DECIMALS} decimal places`;
  return null;
}

// ---- Client-only helpers (no backend twin) ---------------------------------

// Rupees, Indian grouping, paise only when there are any: ₹1,23,456 / ₹12.50
export const rupees = (n) => (n == null
  ? '—'
  : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`);

// "₹250 / doz"
export const rateLabel = (rate, unit) => (rate == null ? '—' : `${rupees(rate)}${unit ? ` / ${unit}` : ''}`);
