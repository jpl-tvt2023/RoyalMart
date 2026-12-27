// Exception flags on outbound POs.
//
// Every flag is DERIVED at read time, never stored. The decisive reason is that
// rate_mismatch depends on outbound_po_lines.rate, which is mutated by the PO
// update endpoint -- a path that never touches receipts. A stored column would
// need invalidation across six separate write paths, one of which has no reason
// to know receipts exist, and that is exactly the shape of bug that produces
// silent drift on a production ERP. There is direct precedent: a line's
// `received` total is already a correlated subquery for the same reason.
//
// Each RECEIPT-scoped flag exposes BOTH a SQL predicate and an equivalent JS
// predicate. The SQL drives list filtering/sorting, the JS labels individual
// receipts on the detail page. They are deliberately duplicated, so a parity
// test pins them together.
//
// `scope` distinguishes the two kinds of predicate:
//   'receipt' (default) -- reads the receipt alias `r` (and the line alias `l`).
//       Rolled up to line level and PO level by the EXISTS wrappers below.
//   'po'                -- reads the outbound_pos alias `p` directly. There is
//       no per-line or per-receipt equivalent (approval is a property of the PO
//       header), so these flags carry no `js` predicate and are excluded from
//       the line/receipt flag lists rather than being wrapped in EXISTS.

// Half of the smallest step a rate is quoted in. Line and billed rates take 3
// decimal places (socks at 0.156 a piece), so 0.156 against 0.152 is a real
// mismatch and the tolerance sits below 0.001. Rates round-trip through SQLite
// REAL, so an exact !== would flag pairs that are equal for every practical
// purpose.
const RATE_EPSILON = 0.0005;

const FLAGS = {
  rate_mismatch: {
    label: 'Rate Mismatch',
    short: 'Rate ≠',
    color: 'red',
    // Only meaningful when an agreed rate actually exists. outbound_po_lines.rate
    // is REAL NOT NULL DEFAULT 0, so "no agreed rate yet" is stored as 0 rather
    // than NULL -- hence the `> 0` guard rather than an IS NOT NULL check.
    // The received_rate IS NOT NULL test also excludes legacy receipts, which
    // predate billed rate being mandatory and have nothing to compare.
    sql: `r.received_rate IS NOT NULL AND l.rate > 0
          AND ABS(r.received_rate - l.rate) > ${RATE_EPSILON}`,
    js: (r, l) => r.received_rate != null && Number(l.rate) > 0
      && Math.abs(Number(r.received_rate) - Number(l.rate)) > RATE_EPSILON,
  },
  missing_incoming_no: {
    label: 'Missing Incoming No',
    short: 'Missing Inc No',
    color: 'yellow',
    // incoming_no is free text and stored trimmed-or-NULL, so IS NULL alone
    // would miss a whitespace-only value that predates that normalisation.
    //
    // A receipt booked straight into Third Party (direct_stage, 091) has no
    // incoming number by design -- nothing arrives anywhere, exactly as a
    // challan into Third Party gets none -- so it is not missing one.
    sql: "(r.incoming_no IS NULL OR TRIM(r.incoming_no) = '') AND r.direct_stage IS NULL",
    js: (r) => (r.incoming_no == null || String(r.incoming_no).trim() === '') && r.direct_stage == null,
  },
  non_numeric_incoming_no: {
    label: 'Incoming No Not a Number',
    short: 'Inc No ≠ #',
    color: 'yellow',
    // The Incoming No is digits only (the user, 2026-12-19), and every save
    // enforces it -- this surfaces the receipts saved before that, keyed as
    // free text (IN-4521, 01/july, 349 (MKC-12)), until someone corrects them.
    // RAMS lists a delivery's lines by this number, so until then such a
    // receipt can sit apart from the rest of its delivery there.
    //
    // A blank value is missing_incoming_no's business, not this flag's. GLOB is
    // SQLite's built-in pattern match: '*[^0-9]*' is "holds a non-digit".
    sql: "r.incoming_no IS NOT NULL AND TRIM(r.incoming_no) <> '' AND TRIM(r.incoming_no) GLOB '*[^0-9]*'",
    js: (r) => r.incoming_no != null && String(r.incoming_no).trim() !== '' && /\D/.test(String(r.incoming_no).trim()),
  },
  missing_incoming_stage: {
    label: 'Missing Incoming Stage',
    short: 'No Stage',
    color: 'yellow',
    // A receipt whose incoming number predates the prefix scheme. It has a
    // number but no prefix, so nothing says which processing stage the goods
    // arrived at, and the lot cannot appear on any Stitching tab. Deliberately
    // NOT folded into missing_incoming_no: that one means "nobody recorded the
    // gate number", this one means "the number is there, the stage is not", and
    // they are fixed by different people. Receipts with no incoming number at
    // all already raise missing_incoming_no and are excluded here so a single
    // omission does not light up two flags.
    //
    // STITCHING ARTICLES ONLY -- the goes_to_stitching tick. Only those travel
    // the stage chain, so a stage is meaningless on a receipt of corrugated boxes -- and
    // without this every packaging receipt ever recorded would raise it. The
    // flag resolves the article through the (category, item_name, unit_metric)
    // triple the line carries, since a line holds no product id.
    sql: `r.incoming_no IS NOT NULL AND TRIM(r.incoming_no) <> '' AND r.incoming_prefix_id IS NULL
          AND r.direct_stage IS NULL
          AND EXISTS (SELECT 1 FROM outbound_products op
                       WHERE op.category = l.category AND op.item_name = l.item_name
                         AND op.unit_metric = l.unit_metric AND op.goes_to_stitching = 1)`,
    js: (r, l) => r.incoming_no != null && String(r.incoming_no).trim() !== ''
      && r.incoming_prefix_id == null && r.direct_stage == null && Number(l?.goes_to_stitching) === 1,
  },
  missing_warehouse: {
    label: 'Missing Warehouse',
    short: 'No Whse',
    color: 'yellow',
    // Goods that never reach the Stitching page name the warehouse they were
    // received at on the receipt itself (migration 107) -- required on every new
    // one, so this surfaces the receipts saved before the question existed,
    // until someone edits them and picks one.
    //
    // NON-STITCHING ARTICLES ONLY -- the mirror image of missing_incoming_stage.
    // A stitching receipt stores no warehouse of its own: where it sits follows
    // from its stage, and one with no stage is that flag's business. The JS half
    // reads the row's warehouse_id, which the detail query coalesces from the
    // prefix and this column -- on a non-stitching receipt it is this column,
    // since one never has a prefix.
    //
    // NOR A RECEIPT BOOKED WITH A STAGE (2026-12-27): that is a Stitching lot
    // for good, even once its article is unticked (Handkerchief in doz), and its
    // stage still says where it is.
    sql: `r.warehouse_id IS NULL AND r.incoming_prefix_id IS NULL AND r.direct_stage IS NULL
          AND NOT EXISTS (SELECT 1 FROM outbound_products op
                           WHERE op.category = l.category AND op.item_name = l.item_name
                             AND op.unit_metric = l.unit_metric AND op.goes_to_stitching = 1)`,
    js: (r, l) => r.warehouse_id == null && r.incoming_prefix_id == null && !r.direct_stage
      && Number(l?.goes_to_stitching) !== 1,
  },
  not_approved: {
    label: 'Not Approved',
    short: 'Not Appr',
    color: 'orange',
    scope: 'po',
    // approved_by is optional at creation but mandatory on every later edit, so
    // in practice this surfaces POs created and never touched again, plus rows
    // that predate the mandatory-approver rule.
    sql: 'p.approved_by IS NULL',
  },
};

const FLAG_KEYS = Object.keys(FLAGS);

// Flags that describe a receipt. Everything the line- and receipt-level views
// can meaningfully label, and the only ones with a `js` predicate to pair
// against the SQL.
const RECEIPT_FLAG_KEYS = FLAG_KEYS.filter(k => (FLAGS[k].scope || 'receipt') === 'receipt');

// Correlates on the OUTER alias `p` (outbound_pos), for the list query. A
// PO-scoped predicate already reads `p`, so it is used as-is -- wrapping it in
// the receipt EXISTS would make it silently false for any PO with no receipts.
const poFlagExists = (k) => (FLAGS[k].scope === 'po' ? `(${FLAGS[k].sql})` : `EXISTS (
  SELECT 1 FROM outbound_po_lines l
  JOIN outbound_po_line_receipts r ON r.line_id = l.id
  WHERE l.po_id = p.id AND l.deleted_at IS NULL AND r.deleted_at IS NULL
    AND (${FLAGS[k].sql}))`);

// Correlates on the OUTER alias `l` (outbound_po_lines), so l.rate resolves to
// the outer line -- which is exactly what rate_mismatch needs. Only ever called
// with RECEIPT_FLAG_KEYS.
const lineFlagExists = (k) => `EXISTS (
  SELECT 1 FROM outbound_po_line_receipts r
  WHERE r.line_id = l.id AND r.deleted_at IS NULL AND (${FLAGS[k].sql}))`;

const receiptFlags = (receipt, line) => RECEIPT_FLAG_KEYS.filter(k => FLAGS[k].js(receipt, line));

// The EXISTS columns come back as 0/1 -- collapse them into a key array. Safe
// for line rows too: they simply carry no flag_ column for the PO-scoped keys.
const pickFlags = (row) => FLAG_KEYS.filter(k => row[`flag_${k}`]);

const flagSelect = (fn, keys = FLAG_KEYS) => keys.map(k => `${fn(k)} AS flag_${k}`).join(',\n');

module.exports = {
  FLAGS, FLAG_KEYS, RECEIPT_FLAG_KEYS, RATE_EPSILON,
  poFlagExists, lineFlagExists, receiptFlags, pickFlags, flagSelect,
};
