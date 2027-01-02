// Stock counts (migrations 102, 103): the status rules.
//
// Two things are recorded -- counts (stock_counts, one per IST day that has a
// scan) and the stickers scanned on each (stock_count_scans). Every figure
// follows from them by the rules below. The pages do not work them out from the
// scans, which grow by 5,000 a day: each scan moves a summary on (119,
// stockDaily.service.js) and they read that. tests/helpers/stockRules.js has
// these rules in SQL over the scans, and the tests hold the summary to them.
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
// day it was scanned is that day's own.
//
// There is no "missed scan" figure, no per-day Counts list and no cross-check
// against dispatches any more (all dropped 2026-12-20).
//
// LOCATION: a pack is on the floor of its latest day's scan (seen_floor_id),
// and has NO location until its first scan -- an entry has no floor (106).
// Packs move between floors as a matter of course (client, 2026-11-27), so a
// scan on another floor is not flagged -- the "wrong floor" figure of 102 is
// gone. One scan per pack per day: the day's first scan stands.

// India has no daylight saving, so a fixed offset turns a stored UTC datetime
// into the IST calendar day people saw. Shared with barcodeStation.controller.js.
const IST_DATE = (col) => `date(${col}, '+5 hours', '+30 minutes')`;

// Today in IST, as SQL -- the day a scan is counted on, and the line between
// finished counts and today's.
const IST_TODAY = "date('now', '+5 hours', '+30 minutes')";

module.exports = { IST_DATE, IST_TODAY };
