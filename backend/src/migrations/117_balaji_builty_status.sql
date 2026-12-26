-- STATUS ON BALAJI BUILTY (client, 2026-12-26).
--
-- Each hand-kept builty is Open or Closed, and the page opens on the Open ones.
-- Staff pick the status in the row. Nothing else has to be filled in first
-- (client's choice): unlike Order Summary, closing an entry does not ask for a
-- Dispatch Date, Courier and Tracking ID, which are often blank here.
--
-- Every entry already in the table starts as Open (client's choice), and so
-- does every new one. The DEFAULT does both. The CHECK pins the two words the
-- server accepts (services/balajiBuilty.service.js#STATUSES).
--
-- Additive only, so this file goes AHEAD of the deploy: the code before it
-- never names the column, and the code after it reads it on every list.
--
-- No semicolons may appear in these comments -- migrate.js splits on them.

ALTER TABLE balaji_builty ADD COLUMN status TEXT NOT NULL DEFAULT 'Open'
  CHECK (status IN ('Open', 'Closed'))
