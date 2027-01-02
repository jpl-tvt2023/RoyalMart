const { IST_TODAY } = require('../../src/services/stockCount.service');

// The stock rules (src/services/stockCount.service.js) written out in SQL over
// the raw scans: the yardstick for the saved summary the app really reads.
// Far too slow for a page -- it walks every sighting ever made.

const STATUS = { IN_STOCK: 'in_stock', OUT: 'out', NOT_COUNTED: 'not_counted' };

// The full state rules, over every key and every day. The app reads none
// of this -- it reads the saved summary (stockDaily.service.js). This is the
// definition that summary, and every page on it, is held to. Use as `WITH ${STATE_CTES} SELECT ...`.
//   days       every count (one per IST day) with its seq and `finished`
//   cc         the finished counts -- the only ones that decide Out
//   latest     the latest finished seq (0 before Day 1 has finished)
//   ks         each sighted key's first and last seq, today's scans included
//   kstate     EVERY key: status, first/last seq, the floor it was last seen
//              on (NULL if never), and its batch's article, pack size
// days, cc and ks are read many times per query, so they are MATERIALIZED
// (computed once) rather than inlined at every reference.
const STATE_CTES = `
  days AS MATERIALIZED (
    SELECT id, count_date, started_by, started_at,
           ROW_NUMBER() OVER (ORDER BY count_date) AS seq,
           (count_date < ${IST_TODAY}) AS finished
      FROM stock_counts
  ),
  cc AS MATERIALIZED (SELECT * FROM days WHERE finished),
  latest AS (SELECT COALESCE(MAX(seq), 0) AS seq FROM cc),
  ks AS MATERIALIZED (
    SELECT s.label_key, MIN(d.seq) AS first_seq, MAX(d.seq) AS last_seq
      FROM stock_count_scans s JOIN days d ON d.id = s.count_id
     GROUP BY s.label_key
  ),
  kstate AS (
    SELECT k.label_key, k.batch_id, k.label_no,
           b.article_id, b.outbound_vendor_id, b.pack_size,
           ks.first_seq, ks.last_seq,
           ls.floor_id AS seen_floor_id,
           CASE WHEN ks.label_key IS NULL THEN '${STATUS.NOT_COUNTED}'
                WHEN ks.last_seq >= (SELECT seq FROM latest) THEN '${STATUS.IN_STOCK}'
                ELSE '${STATUS.OUT}' END AS status
      FROM label_keys k
      JOIN label_batches b ON b.id = k.batch_id
      LEFT JOIN ks ON ks.label_key = k.label_key
      LEFT JOIN days lc ON lc.seq = ks.last_seq
      LEFT JOIN stock_count_scans ls ON ls.count_id = lc.id AND ls.label_key = k.label_key
  )`;

// The packs held on a past day D -- the gap rule above -- each with the floor
// it counts on that day. Use as `WITH ${HELD_ON_DAY_CTES} ...`, binding D
// twice (both ? are D). Stands alone: no STATE_CTES.
//   on_after  each key's first sighting on or after D (D's own, if scanned on D)
//   held      those also seen on or before D -- in stock on D
//   packs     one row per held pack: article, pack size, and the floor of that
//             first sighting on or after D -- where it turned up next
// stockCount.test.js#expectHeldMatchesStateRules pins it to STATE_CTES
// (held on D <=> first_seq <= seq(D) <= last_seq) on every day of its scenario.
const HELD_ON_DAY_CTES = `
  on_after AS (
    SELECT s.label_key, MIN(c.count_date) AS at_date
      FROM stock_counts c CROSS JOIN stock_count_scans s ON s.count_id = c.id
     WHERE c.count_date >= ?
     GROUP BY s.label_key
  ),
  held AS (
    SELECT a.label_key, a.at_date
      FROM on_after a
     WHERE EXISTS (SELECT 1 FROM stock_count_scans s2 JOIN stock_counts c2 ON c2.id = s2.count_id
                    WHERE s2.label_key = a.label_key AND c2.count_date <= ?)
  ),
  packs AS (
    SELECT h.label_key, b.article_id, b.pack_size, s.floor_id
      FROM held h
      JOIN stock_counts c       ON c.count_date = h.at_date
      JOIN stock_count_scans s  ON s.count_id = c.id AND s.label_key = h.label_key
      JOIN label_keys k         ON k.label_key = h.label_key
      JOIN label_batches b      ON b.id = k.batch_id
  )`;

module.exports = { STATUS, STATE_CTES, HELD_ON_DAY_CTES };
