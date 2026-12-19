-- BILLS ON OUTBOUND LOTS (client, 2026-12-19).
--
-- A person attaches the bill where the goods are booked, by picking a file or
-- taking a photo -- the vendor's bill on a receipt (on the PO page, in the
-- receipt form, or on the Stitching page), the party's job-work bill on a
-- challan (on the Stitching page). A PO's page lists every bill of the PO,
-- receipts and the challans of each stage after them. Bills stay in ROMS:
-- RAMS keeps its own attachments (client, 2026-12-19).
--
-- One bill may cover several lots -- several receipts, or several challan
-- lines, never a mix -- on ONE PO. It is stored once and put on each.
--
-- file_blobs          each distinct file once, keyed by the SHA-256 of the
--                     bytes a download gives back. size is those bytes,
--                     stored_size what is kept. encoding gzip means the chunks
--                     are the gzip of the file (PDFs often shrink).
-- file_chunks         the stored bytes in pieces of 512 KB, so no single
--                     request to the database carries a whole file.
-- outbound_bill_files a file on a lot. src + ref_id name the row the way the
--                     Stitching page does -- receipt is
--                     outbound_po_line_receipts.id, entry is
--                     stitching_entries.id. No foreign key on ref_id: it points
--                     into two tables, and other suites clear receipts freely.
--                     po_id is the lot's PO (a challan's is its origin
--                     receipt's), fixed for good, so a PO's bills and the lots
--                     sharing one are a single indexed read. A removal is SOFT
--                     (deleted_at, deleted_by), kept for the record. original_size
--                     is the file as picked, before the browser shrank a photo.
--
-- Additive only: safe to apply before the code that reads it is deployed.
-- No semicolons may appear in these comments -- migrate.js splits on them.

CREATE TABLE IF NOT EXISTS file_blobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  sha256      TEXT    NOT NULL UNIQUE,
  mime        TEXT    NOT NULL,
  size        INTEGER NOT NULL,
  stored_size INTEGER NOT NULL,
  encoding    TEXT    NOT NULL DEFAULT 'none' CHECK (encoding IN ('none','gzip')),
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS file_chunks (
  blob_id INTEGER NOT NULL REFERENCES file_blobs(id) ON DELETE CASCADE,
  seq     INTEGER NOT NULL,
  data    BLOB    NOT NULL,
  PRIMARY KEY (blob_id, seq)
);

CREATE TABLE IF NOT EXISTS outbound_bill_files (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  blob_id       INTEGER NOT NULL REFERENCES file_blobs(id),
  src           TEXT    NOT NULL CHECK (src IN ('receipt','entry')),
  ref_id        INTEGER NOT NULL,
  po_id         INTEGER NOT NULL,
  file_name     TEXT    NOT NULL,
  kind          TEXT    NOT NULL CHECK (kind IN ('pdf','image')),
  original_size INTEGER,
  uploaded_by   INTEGER REFERENCES users(id),
  uploaded_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  deleted_by    INTEGER REFERENCES users(id),
  deleted_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_outbound_bill_files_ref ON outbound_bill_files(src, ref_id);

CREATE INDEX IF NOT EXISTS idx_outbound_bill_files_po ON outbound_bill_files(po_id, blob_id)
