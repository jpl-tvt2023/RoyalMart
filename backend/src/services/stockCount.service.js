// Stock counts (migrations 102, 103): the status rules, in SQL only.
//
// Two things are stored -- counts (stock_counts, one per IST day that has a
// scan) and the stickers scanned on each (stock_count_scans). Everything below
// is derived from them at read time, the house rule for anything derivable.
// There is deliberately NO JS twin, so no parity test: every list, total and
// page is computed in SQL.
//
// THE COUNT IS THE DAY (103). There is no Start and no Close: the day's first
// scan creates its count, every scan that day joins it, and at midnight IST it
// is FINISHED -- a count is finished when its count_date is before today. Every
// day with a scan is a full count (the client's choice, no exceptions).
//
// `seq` is a day's position among all counts, by date. Today, if it has scans,
// is always the newest row, so its seq is the last. `latest` is the newest
// FINISHED seq (0 before Day 1 has finished).
//
// Per sticker (label_key), from its sightings on EVERY day, today's included:
//
//   in_stock     seen on the latest finished day, or today. A pack scanned
//                today is In Stock at once -- evening deliveries too.
//   out          last seen before the latest finished day. It went Out on the
//                finished day after its last sighting -- at once, no waiting.
//   not_counted  never scanned. NEVER Out, and in NO figure (client,
//                2026-12-16): a sticker counts only from its first scan, so
//                no report, total or station Expected includes it. Kept only
//                as the honest answer to a one-key lookup.
//
// HELD ON A PAST DAY D (client, 2026-12-20 -- the gap rule): seen on or before
// D AND seen on or after D (today's scans included). So a pack scanned on day
// 1, missed on day 2 and scanned again on day 3 WAS in stock on day 2: the
// scanner missed it, it never left. There is no limit on the gap. A pack
// never seen again after day 1 went Out on day 2, as above. Past days
// therefore correct themselves: when a missed pack turns up, every day it was
// missed on gains it. Its place on a missed day is where it TURNED UP NEXT
// (client's choice) -- the floor of its first scan on or after D, which on a
// day it was scanned is that day's own. See HELD_ON_DAY_CTES.
//
// There is no "missed scan" figure, no per-day Counts list and no cross-check
// against dispatches any more (all dropped 2026-12-20).
//
// LOCATION: a pack is on the floor of its latest day's scan (seen_floor_id),
// and has NO location until its first scan -- an entry has no floor (106).
// Packs move between floors as a matter of course (client, 2026-11-27), so a
// scan on another floor is not flagged -- the "wrong floor" figure of 102 is
// gone. One scan per pack per day: the day's first scan stands.

const STATUS = { IN_STOCK: 'in_stock', OUT: 'out', NOT_COUNTED: 'not_counted' };

// India has no daylight saving, so a fixed offset turns a stored UTC datetime
// into the IST calendar day people saw. Shared with barcodeStation.controller.js.
const IST_DATE = (col) => `date(${col}, '+5 hours', '+30 minutes')`;

// Today in IST, as SQL -- the day a scan is counted on, and the line between
// finished counts and today's.
const IST_TODAY = "date('now', '+5 hours', '+30 minutes')";

// The full state rules, over every key and every day. The reports read LIVE_CTES
// or HELD_ON_DAY_CTES below, which are far cheaper -- this is the definition the
// tests hold both of them, and the station's progress, to. Use as `WITH ${STATE_CTES} SELECT ...`.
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

// STATE_CTES for the reports that only want stock as it is NOW: the same days,
// cc, latest and kstate (status, last_seq, seen_floor_id...), but kstate holds
// only the keys seen on the last three counts that matter -- today's, the
// latest finished one, and the one before it. Use as `WITH ${LIVE_CTES} ...`.
//
// Those three decide everything live: a key is In Stock if it was seen today or
// on the latest finished day, and went Out on the last count if it was last
// seen on the day before that. Any other key has been Out for longer, or was
// never scanned, and is in no live figure. They are the NEWEST counts, so a
// key's latest sighting among them is its latest of all. There is no first_seq.
//
// Turso bills every row read. STATE_CTES walks every sighting ever made (177k by
// 2027-01-02, 5k more each day) -- 595k rows a request and climbing. This reads
// about three days' worth, however many counts pile up.
//
//   CROSS JOIN  SQLite keeps the written order, so each day's scans are read by
//               the primary key (count_id, label_key) and the rest never are.
//   floor_id    comes from the row that holds MAX(d.seq): SQLite's documented
//               rule for a bare column beside a single MAX().
// tests/stockCount.test.js#expectLiveMatchesStateRules pins it to STATE_CTES.
const LIVE_CTES = `
  days AS MATERIALIZED (
    SELECT id, count_date, started_by, started_at,
           ROW_NUMBER() OVER (ORDER BY count_date) AS seq,
           (count_date < ${IST_TODAY}) AS finished
      FROM stock_counts
  ),
  cc AS MATERIALIZED (SELECT * FROM days WHERE finished),
  latest AS MATERIALIZED (SELECT COALESCE(MAX(seq), 0) AS seq FROM cc),
  ks AS MATERIALIZED (
    SELECT s.label_key, MAX(d.seq) AS last_seq, s.floor_id
      FROM days d CROSS JOIN stock_count_scans s ON s.count_id = d.id
     WHERE d.seq >= (SELECT seq FROM latest) - 1
     GROUP BY s.label_key
  ),
  kstate AS (
    SELECT ks.label_key, k.batch_id, k.label_no,
           b.article_id, b.outbound_vendor_id, b.pack_size,
           ks.last_seq,
           ks.floor_id AS seen_floor_id,
           CASE WHEN ks.last_seq >= (SELECT seq FROM latest) THEN '${STATUS.IN_STOCK}'
                ELSE '${STATUS.OUT}' END AS status
      FROM ks
      CROSS JOIN label_keys k    ON k.label_key = ks.label_key
      CROSS JOIN label_batches b ON b.id = k.batch_id
  )`;

// The packs held on a past day D -- the gap rule above -- each with the floor
// it counts on that day. Use as `WITH ${HELD_ON_DAY_CTES} ...`, binding D
// twice (both ? are D). Stands alone: no STATE_CTES, no window functions, so
// it reads only the scans from D on plus one index probe per key -- cheap even
// as the counts pile up (the 78a007f lesson: STATE_CTES walks every sighting).
// The CROSS JOIN is what keeps that promise: it makes SQLite start from the days
// and read only their scans. Left to choose, it walked every sighting in key
// order to save sorting the GROUP BY.
//   on_after  each key's first sighting on or after D (D's own, if scanned on D)
//   held      those also seen on or before D -- in stock on D
//   packs     one row per held pack: article, pack size, and the floor of that
//             first sighting on or after D -- where it turned up next
// tests/stockCount.test.js#expectHeldMatchesStateRules pins it to STATE_CTES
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

module.exports = {
  STATUS, IST_DATE, IST_TODAY,
  STATE_CTES, LIVE_CTES, HELD_ON_DAY_CTES,
};
