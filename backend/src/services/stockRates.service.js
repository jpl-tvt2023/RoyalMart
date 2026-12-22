// The stock rate card (migration 109): rupees per article unit, set by an
// Admin as often as daily, every change kept and dated. A pack is worth
// pack_size x the rate in force on the day it is valued.
//
// No decimal limit (client, 2026-12-22): a rate is kept, shown and used
// exactly as typed -- 0.0825 per pc is 0.0825, never 0.08 or 0.083.
//
// MIRROR of frontend/src/utils/stockRates.js -- the server enforces, the
// client's single-rate form gives instant feedback, and both reject the same
// input with the SAME message. Change one side, change the other:
// tests/stockValue.test.js and src/utils/__tests__/stockRates.test.js assert
// the same strings.

const RATE_MAX = 10000000;

const isBlank = (v) => v == null || String(v).trim() === '';

// null when the rate is fine, else the message.
function rateError(value) {
  if (isBlank(value)) return 'Rate is required';
  const n = Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return 'Rate must be a number >= 0';
  if (n > RATE_MAX) return `Rate cannot be more than ${RATE_MAX}`;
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

module.exports = { RATE_MAX, rateError, RATE_IN_FORCE };
