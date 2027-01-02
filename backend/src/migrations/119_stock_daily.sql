-- A DAY'S STOCK, SAVED (2027-01-02).
--
-- The stock pages used to work stock out from every scan each time they were
-- opened -- 5,000 more a day, and Turso bills every row read. Each scan now also
-- moves a small summary on, in its own transaction
-- (services/stockDaily.service.js), and the pages read that.
--
-- stock_count_scans stays the record and is never trimmed. Both tables here can
-- be rebuilt from it at any time: node scripts/rebuild-stock-daily.js
--
-- stock_daily: one row per count day, floor and article.
--   held_*  in stock on that day, by the gap rule: a pack missed that day and
--           scanned again later was there all along, on the floor it turned up on
--   last_*  the packs whose MOST RECENT scan was on that day and floor. From the
--           latest finished day on, they are the live stock
-- stock_count_people: how many each operator scanned on a day.
--
-- This file may go AHEAD of the deploy: the code before it never names these
-- tables. Once the new code is live, run the rebuild to fill them.
--
-- No semicolons may appear in these comments -- migrate.js splits on them.

CREATE TABLE stock_daily (
  count_id   INTEGER NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  floor_id   INTEGER NOT NULL REFERENCES floors(id),
  article_id INTEGER NOT NULL REFERENCES packaging_raw_materials(id),
  held_packs INTEGER NOT NULL DEFAULT 0,
  held_qty   INTEGER NOT NULL DEFAULT 0,
  last_packs INTEGER NOT NULL DEFAULT 0,
  last_qty   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (count_id, floor_id, article_id)
);

CREATE TABLE stock_count_people (
  count_id INTEGER NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  operator TEXT NOT NULL,
  scanned  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (count_id, operator)
)
