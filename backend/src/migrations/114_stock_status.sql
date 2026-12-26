-- STOCK STATUS (client 2026-12-20). A page under Stocks that sets the stock we
-- held at the latest finished count (T-1) against what OPEN marketplace POs
-- still need, and flags what is Short or Below the minimum the client sets.
-- Nothing derivable is stored: stock, demand, what is left and the status are
-- all worked out at read time. This file adds only the two facts a person has
-- to say.
--
-- 1. packaging_raw_materials.raw_product_id -- "this article counts as stock of
--    that raw product". The SKU recipes (product_requirements) count raw
--    products, broad buckets such as WB or Ankle Socks - Black, in PIECES. The
--    Barcode Station stickers name catalog articles, finer ones such as
--    Handkerchief 1200 WB or Socks Ankle Crown Black, in DOZENS. The two lists
--    were never linked, so raw-material stock could not be set against demand.
--    Many articles may point at one raw product, and an article points at one
--    at most, so no pack is ever counted twice. The controller allows the link
--    only on a Raw Material article counted in dozens or pieces (umKind).
--    Packaging and Barcode articles already match their recipes by id, and
--    Others (tape, bags) are consumables no recipe names.
--    ON DELETE SET NULL because raw products are hard deletes (SKU Products):
--    deleting one unlinks its articles rather than failing on the key.
--
-- 2. min_stock -- the minimum we want left after open POs. Kept where the
--    comparison is made: on raw_products for raw material (in PIECES, the unit
--    the recipes count in), and on packaging_raw_materials for everything else
--    (in the article's own unit_metric). NULL means no minimum is set. There is
--    deliberately no maximum: the client asked for a minimum only.
--
-- Additive only -- old code never reads these columns, so this file can be
-- applied ahead of the deploy.
--
-- No semicolons may appear in these comments -- migrate.js splits on them.

ALTER TABLE packaging_raw_materials ADD COLUMN raw_product_id INTEGER REFERENCES raw_products(id) ON DELETE SET NULL;

ALTER TABLE packaging_raw_materials ADD COLUMN min_stock REAL;

ALTER TABLE raw_products ADD COLUMN min_stock REAL;

CREATE INDEX IF NOT EXISTS idx_packaging_raw_materials_raw_product ON packaging_raw_materials(raw_product_id)
