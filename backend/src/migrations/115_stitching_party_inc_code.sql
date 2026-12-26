-- THE INCOMING NO IS THE HOLDER'S NUMBER, CODED BY THE HOLDER (the user,
-- 2026-12-23).
--
-- What the warehouse and the job workers actually do. Everyone who takes goods
-- in keeps his own book and numbers what arrives in it: Panchal's gate register
-- runs 1, 2 ... 389, Swastik's its own 1 ... 33, and each job-work party its own
-- series -- Mahakali creation MKC-1 ... MKC-29, Shri Swami Samarth SSW-1 ...,
-- Siddhivinayak Hankies SVS-1 ..., Vicky Mhatre VM-1 ... VM-40. The series are
-- separate, so MKC-29 and SVS-29 are two different lots of fabric, and both are
-- live on prod.
--
-- Until 2026-12-19 the Incoming No on a receipt was free text and staff typed
-- the party's code into it (VM-39). The digits-only rule of that day (RAMS lists
-- a delivery's lines by this number, and free text let one gate entry be keyed
-- several ways) took the code away: the next 29 from Mahakali and the next 29
-- from Siddhivinayak would both have printed STC29. And every tab glued the
-- STAGE code on (STCSSW-18, PKDSSW-18, PNLSSW-18), so the same goods looked
-- like a different number on each tab.
--
-- THE CODE IS NOW THE PARTY'S, AND CONFIGURABLE. This column is the party's
-- Inc No code -- 2 to 5 letters, unique across parties, set on Admin, Purchase
-- Config, Stitching Parties. It is deliberately NOT short_name: that one prints
-- in the party tags under the PO party ("Stitching - MC"), may be up to ten
-- characters of anything (one party holds "Chetan Pat"), and nothing said the
-- two should move together.
--
-- STAFF TYPE ONLY THE DIGITS. A receipt at Processing, Stitching or Packing
-- names its Stage Party -- who holds the goods there, the one whose book the
-- number is in -- and the code is read off that party at read time, never
-- stored on the lot. Renaming a code relabels every lot under it at once, the
-- same trade the warehouses master made in 096. At a warehouse the code is the
-- warehouse's own prefix (PNL, SKW), as it always was.
--
-- ONE ORIGINAL NUMBER, THE HOLDER'S CODE IN FRONT. The number typed on the
-- origin receipt is the OG. A lot further down the chain shows the code of
-- whoever holds it now ahead of that OG -- SVS-26 at Siddhivinayak, VM / SVS-26
-- once Vicky packs it, PNL / SVS-26 at Panchal -- so Vicky's own 26th lot
-- (VM-26) never reads the same as Siddhivinayak's 26th in her hands. Worked out
-- in SQL by holderCodeSql and incomingLabelSql in stitching.service.js.
--
-- PRE-FILLED for the four parties whose codes are evident from the numbers
-- already typed. Matched by name, ignoring case, and only where none is set,
-- so a database without these parties -- the test suite's -- is untouched.
--
-- THE NUMBERS ALREADY STORED are reduced to their digits where, and only
-- where, they are exactly the holder's own code, a hyphen and digits: a
-- receipt's against its own Stage Party, a challan's against its origin
-- receipt's (the number a challan carries is the origin's). VM-39 on a receipt
-- Vicky Mhatre holds becomes 39 and reads VM-39 exactly as before. Anything
-- else is left as typed and keeps raising non_numeric_incoming_no, to be
-- corrected by hand: 151 (MKC-12), Vicky mhatre - 27, Swastik - 2, or VM-29 on
-- a receipt booked straight into Panchal, which no party holds. Soft-deleted
-- rows are converted too, so one restored later reads the same way. No audit
-- rows -- the label people see does not change.
--
-- Additive. The code that reads inc_code goes out after this file is applied.

ALTER TABLE stitching_parties ADD COLUMN inc_code TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_stitching_parties_inc_code
  ON stitching_parties (inc_code COLLATE NOCASE) WHERE inc_code IS NOT NULL;

UPDATE stitching_parties SET inc_code = 'MKC'
 WHERE name = 'Mahakali creation' COLLATE NOCASE AND inc_code IS NULL;

UPDATE stitching_parties SET inc_code = 'SSW'
 WHERE name = 'Shri Swami Samarth' COLLATE NOCASE AND inc_code IS NULL;

UPDATE stitching_parties SET inc_code = 'SVS'
 WHERE name = 'Siddhivinayak Hankies' COLLATE NOCASE AND inc_code IS NULL;

UPDATE stitching_parties SET inc_code = 'VM'
 WHERE name = 'Vicky Mhatre' COLLATE NOCASE AND inc_code IS NULL;

UPDATE stitching_entries
   SET incoming_no = SUBSTR(TRIM(incoming_no), LENGTH((
         SELECT p.inc_code FROM outbound_po_line_receipts o
           JOIN stitching_parties p ON p.name = o.stage_party_name COLLATE NOCASE
          WHERE o.id = stitching_entries.origin_receipt_id)) + 2)
 WHERE EXISTS (
         SELECT 1 FROM outbound_po_line_receipts o
           JOIN stitching_parties p ON p.name = o.stage_party_name COLLATE NOCASE
          WHERE o.id = stitching_entries.origin_receipt_id
            AND p.inc_code IS NOT NULL
            AND UPPER(TRIM(stitching_entries.incoming_no)) LIKE UPPER(p.inc_code) || '-%'
            AND SUBSTR(TRIM(stitching_entries.incoming_no), LENGTH(p.inc_code) + 2) <> ''
            AND SUBSTR(TRIM(stitching_entries.incoming_no), LENGTH(p.inc_code) + 2) NOT GLOB '*[^0-9]*');

UPDATE outbound_po_line_receipts
   SET incoming_no = SUBSTR(TRIM(incoming_no), LENGTH((
         SELECT p.inc_code FROM stitching_parties p
          WHERE p.name = outbound_po_line_receipts.stage_party_name COLLATE NOCASE)) + 2)
 WHERE EXISTS (
         SELECT 1 FROM stitching_parties p
          WHERE p.name = outbound_po_line_receipts.stage_party_name COLLATE NOCASE
            AND p.inc_code IS NOT NULL
            AND UPPER(TRIM(outbound_po_line_receipts.incoming_no)) LIKE UPPER(p.inc_code) || '-%'
            AND SUBSTR(TRIM(outbound_po_line_receipts.incoming_no), LENGTH(p.inc_code) + 2) <> ''
            AND SUBSTR(TRIM(outbound_po_line_receipts.incoming_no), LENGTH(p.inc_code) + 2) NOT GLOB '*[^0-9]*')
