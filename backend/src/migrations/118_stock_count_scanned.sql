-- RUNNING TOTAL ON A DAY'S STOCK COUNT (2027-01-02).
--
-- Turso bills every row read, and each scan used to count the whole day's scans
-- again just to answer "N scanned today" -- about 450 million rows a month.
-- The day now carries its total, moved on in the same transaction as the scans
-- (stockCount.controller.js#scan).
--
-- NULL means "not totalled yet" and is deliberately NOT backfilled: the next
-- scan counts the day once and carries on from there. So this file may go AHEAD
-- of the deploy. The code before it never names the column, and the scans that
-- code takes in between are counted when the new code first runs.
--
-- If old code ever takes scans again after the new code has (a rollback), put
-- today's back to NULL and the next scan recounts it:
--   UPDATE stock_counts SET scanned = NULL
--
-- No semicolons may appear in these comments -- migrate.js splits on them.

ALTER TABLE stock_counts ADD COLUMN scanned INTEGER
