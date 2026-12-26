// Display metadata for the outbound PO exception flags. The flags themselves
// are computed server-side (see backend/src/services/outboundPOFlags.js) and
// arrive as an array of keys on each PO, line, and receipt — this module only
// decides how they look.

export const FLAG_META = {
  rate_mismatch: {
    label: 'Rate Mismatch',
    short: 'Rate ≠',
    color: 'red',
    hint: 'The rate the vendor billed differs from the rate agreed on the PO line',
  },
  missing_incoming_no: {
    label: 'Missing Incoming No',
    short: 'Missing Inc No',
    color: 'yellow',
    hint: 'This receipt was saved without a warehouse incoming number',
  },
  // Receipts saved before the Incoming No became digits only (2026-12-19).
  non_numeric_incoming_no: {
    label: 'Incoming No Not a Number',
    short: 'Inc No ≠ #',
    color: 'yellow',
    hint: 'This receipt’s Incoming No is not a plain number. Edit the receipt and enter the gate number in digits only',
  },
  missing_incoming_stage: {
    label: 'Missing Incoming Stage',
    short: 'No Stage',
    color: 'yellow',
    hint: 'This receipt has an incoming number but no stage prefix, so the lot does not appear on the Stitching page',
  },
  // Goods that never reach the Stitching page name their own warehouse
  // (migration 107); receipts saved before that carry this until edited.
  missing_warehouse: {
    label: 'Missing Warehouse',
    short: 'No Whse',
    color: 'yellow',
    hint: 'This receipt does not say which warehouse the goods were received at',
  },
  // PO-level rather than receipt-level, so it never appears on a line or
  // receipt badge — only on the PO row.
  not_approved: {
    label: 'Not Approved',
    short: 'Not Appr',
    color: 'orange',
    hint: 'This PO has no Approved By value',
  },
};

export const FLAG_KEYS = Object.keys(FLAG_META);

// Filter options: every real flag, plus a pseudo-key for "clean POs only".
export const FLAG_FILTER_OPTIONS = [...FLAG_KEYS, 'none'];

export const flagLabel = (k) => (k === 'none' ? 'No flags' : FLAG_META[k]?.label || k);
