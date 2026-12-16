-- STOCK VALUE IN RUPEES, PER WAREHOUSE AND PER ARTICLE (client, 2026-12-16).
--
-- The Barcode Station was built so the business knows how much stock it holds
-- in each warehouse, in rupees -- a total, and one line per article. The counts
-- (102, 103) already say which packs are in stock and on which floor. Two
-- things were missing, and this file adds both.
--
-- 1. WHICH WAREHOUSE A FLOOR IS IN. Floors were a name-only master, kept apart
--    from the warehouses master (096) on purpose when the station was young.
--    The floor names on prod already say where they are -- "Swastik 1st Floor",
--    "Panchal Ground Floor" -- so the link was only ever in a person's head.
--    floors.warehouse_id makes it data: a pack's warehouse is the warehouse of
--    the floor it was last scanned on, and a rename of either touches one row.
--    It is nullable here (SQLite cannot add a NOT NULL column without a
--    default, and a default warehouse would be a guess). The floors controller
--    requires it on every create and edit, and the value report groups any
--    floor still without one as "No warehouse" so nothing drops out silently.
--    The backfill below matches the two warehouses by the first word of the
--    floor name. Anything it cannot place stays NULL for an Admin to set.
--
-- 2. WHAT AN ARTICLE IS WORTH TODAY. Value is today's price, not what the
--    goods cost when they came in (client's rule) -- an Admin uploads a rate
--    card, as often as daily. A rate is rupees per the ARTICLE'S OWN UNIT
--    (per dozen, per pc, per kg), so one rate covers every pack size and a
--    pack is worth pack_size x rate. Every upload is KEPT, dated: the rate in
--    force on day D is the row with the latest effective_date on or before D,
--    so a past count day is valued at that day's prices. Re-uploading the same
--    day replaces that day's rate (UNIQUE article_id, effective_date) and
--    leaves earlier days alone. Nothing here is derivable, so it is stored.
--
-- ROMS otherwise holds no financial data (2026-10-03). Stock valuation is the
-- one deliberate exception, shown to Admin/Owner only on the Stock page.
--
-- Additive only: safe to apply before the code that reads it is deployed.

ALTER TABLE floors ADD COLUMN warehouse_id INTEGER REFERENCES warehouses(id);

UPDATE floors
   SET warehouse_id = (SELECT id FROM warehouses WHERE code = 'PCL')
 WHERE warehouse_id IS NULL AND name LIKE 'Panchal%';

UPDATE floors
   SET warehouse_id = (SELECT id FROM warehouses WHERE code = 'SKW')
 WHERE warehouse_id IS NULL AND name LIKE 'Swastik%';

CREATE TABLE article_rates (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id     INTEGER NOT NULL REFERENCES packaging_raw_materials(id),
  rate           REAL NOT NULL CHECK (rate >= 0),
  effective_date TEXT NOT NULL CHECK (effective_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  created_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (article_id, effective_date)
);

CREATE INDEX idx_article_rates_article_date ON article_rates (article_id, effective_date)
