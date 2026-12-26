-- RECEIPTS IN THE UNIT THE GOODS ARRIVE IN (client, 2026-12-20).
--
-- Since 084 a receipt has been counted in the unit its PO line was ordered in,
-- and nothing else -- the client asked for that, and resolveReceiptMetric
-- refused any other unit. The client now reverses it. Two articles are bought
-- in one unit and delivered and billed in another:
--
--   Socks    ordered in doz, the vendor delivers and bills in pcs
--            (the rate on the line, around 20 to 30 rupees, is per piece).
--   Fabric   ordered in Taga, the mill delivers and bills in mtr
--            (the rate, around 80 rupees, is per metre).
--
-- So a receipt may now be counted in the ARRIVAL unit, picked on the form and
-- offered first, while the line goes on counting in its own unit.
--
-- outbound_products.receive_unit_metric
--   The unit this article arrives and is billed in, when it is not the unit it
--   is ordered in. Set by an Admin on the Outbound Product List ("Receive in"),
--   per (category, item_name, unit_metric) row -- the same triple the "Goes
--   through Stitching" tick hangs off, and read the same way. NULL means
--   receipts are counted in the ordered unit only, which is every row today.
--   Deliberately a setting rather than derived from the unit's name: Socks and
--   Handkerchief are both ordered in doz, and only Socks arrive in pcs.
--
-- outbound_po_line_receipts.line_qty
--   How much of the ORDER this delivery accounts for, in the line's own unit.
--   received_qty keeps the meaning 084 gave it -- the quantity in the
--   receipt's own unit_metric, which is what the bill says and what RAMS reads
--   beside unit_metric -- so a socks receipt holds 3600 pcs and line_qty 300.
--   NULL when the receipt is counted in the line's own unit, which is every
--   existing row, so nothing is backfilled and the line's received total is
--   SUM(COALESCE(line_qty, received_qty)).
--   Pieces and dozens convert (convertQty, twelve to the dozen), and the server
--   writes the figure itself. Nothing converts metres to Taga -- a Taga varies
--   by roll, as 077 says -- so for fabric it is typed ("Qty in Taga"), exactly
--   as the Taga count is typed today.
--
-- Rates are NOT converted. The Billed Rate is typed as the bill states it and
-- compared with the line's rate as it is, because the line's rate is already
-- quoted per the arrival unit.
--
-- The two known articles are seeded so the form offers the arrival unit from
-- the first deploy. Matched case-insensitively (both columns are NOCASE), and
-- only where an Admin has not set something already. Additive only -- the code
-- that reads these columns goes out after this file is applied.

ALTER TABLE outbound_products ADD COLUMN receive_unit_metric TEXT COLLATE NOCASE;

ALTER TABLE outbound_po_line_receipts ADD COLUMN line_qty REAL;

UPDATE outbound_products
   SET receive_unit_metric = 'pcs'
 WHERE category = 'Raw Material' AND item_name = 'Socks' AND unit_metric = 'doz'
   AND receive_unit_metric IS NULL;

UPDATE outbound_products
   SET receive_unit_metric = 'mtr'
 WHERE category = 'Raw Material' AND item_name = 'Handkerchief - Bundle Fabric' AND unit_metric = 'Taga'
   AND receive_unit_metric IS NULL;
