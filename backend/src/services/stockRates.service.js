// The stock rate card (migration 109): rupees per article unit, uploaded by an
// Admin as often as daily, every upload kept and dated. A pack is worth
// pack_size x the rate in force on the day it is valued.
//
// MIRROR of frontend/src/utils/stockRates.js -- the server enforces, the
// client's single-rate form gives instant feedback, and both reject the same
// input with the SAME message. Change one side, change the other:
// tests/stockValue.test.js and src/utils/__tests__/stockRates.test.js assert
// the same strings.

const RATE_DECIMALS = 3;
const RATE_MAX = 10000000;

const isBlank = (v) => v == null || String(v).trim() === '';

const tooManyDecimals = (n) =>
  Math.abs(Math.round(n * 10 ** RATE_DECIMALS) - n * 10 ** RATE_DECIMALS) > 1e-6;

// null when the rate is fine, else the message.
function rateError(value) {
  if (isBlank(value)) return 'Rate is required';
  const n = Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return 'Rate must be a number >= 0';
  if (n > RATE_MAX) return `Rate cannot be more than ${RATE_MAX}`;
  if (tooManyDecimals(n)) return `Rate can have at most ${RATE_DECIMALS} decimal places`;
  return null;
}

// SERVER ONLY (no client twin): the id of the rate in force for an article on a
// day -- the newest one dated on or before it. The one place that rule is
// written, used by the rate card and by the Stock value report. Both arguments
// are SQL (a column, or '?').
const RATE_IN_FORCE = (articleSql, dateSql) => `(
  SELECT r_in.id FROM article_rates r_in
   WHERE r_in.article_id = ${articleSql} AND r_in.effective_date <= ${dateSql}
   ORDER BY r_in.effective_date DESC LIMIT 1)`;

module.exports = { RATE_DECIMALS, RATE_MAX, rateError, RATE_IN_FORCE };
