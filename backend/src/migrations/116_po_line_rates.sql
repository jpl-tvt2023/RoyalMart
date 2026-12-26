-- WHAT THE MARKETPLACE PO SAYS EACH LINE COSTS, kept for RAMS (the user,
-- 2026-12-26). RAMS shows a PO beside the Tally invoice that billed it, line by
-- line, and marks what differs. Tally has the invoice's rates. The PO's were
-- read by the parsers and dropped, because ROMS otherwise holds no financial
-- data (109).
--
--   rate     per unit, BEFORE tax, as the marketplace file prints or implies it
--   gst_pct  the GST rate on the line in percent (5, 18). NULL where the file
--            does not print one (Amazon Now)
--
-- The tax amount and the line total are derivable from these and qty, so they
-- are not stored. Both are NULL on a PO typed by hand, on Amazon and Flipkart
-- (stock transfers, which RAMS does not match) and on every PO imported before
-- this migration -- the original files were never kept.
--
-- THE RULE: ROMS NEVER DISPLAYS THESE. No page, no Excel download, no audit
-- entry. They leave ROMS only through GET /api/integration/refs/lines, which
-- RAMS reads. The import preview carries them unseen, because Approve and Save
-- sends the previewed lines back.
--
-- Additive only: safe to apply before the code that reads it is deployed.

ALTER TABLE marketplace_po_lines ADD COLUMN rate REAL;

ALTER TABLE marketplace_po_lines ADD COLUMN gst_pct REAL
