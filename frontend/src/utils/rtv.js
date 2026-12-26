// Client mirror of backend/src/services/rtv.service.js (migration 092). The
// server is the authority -- these copies exist so the GRN page can warn before
// a save takes a row off the RTV page, and the RTV page can check a row before
// a round trip. Keep the two in step, message text included.

export const RETURNED_TO_VENDOR = 'Returned to Vendor';

export const RTV_BOOKED = 'RTV Booked';
export const DN_YES = 'DN - Yes';
export const DN_DISPOSED = 'DN - Disposed';
export const RTV_STATUSES = [RTV_BOOKED, DN_YES, DN_DISPOSED];

// The Status filter's "nobody has picked one yet". Twin of BLANK_STATUS.
export const BLANK_STATUS = '__blank__';

export const DELIVERED_VALUES = ['Yes', 'No'];

export const STATUS_COLORS = {
  [RTV_BOOKED]: 'green',
  [DN_YES]: 'blue',
  [DN_DISPOSED]: 'gray',
};

// Twin of RTV_MIN_DISCREPANCY_QTY: the smallest shortfall that counts as a
// return. Below it a short receipt gets no RTV row. (It replaced the RTV page's
// Short Qty filter, 2026-12-27.)
export const RTV_MIN_DISCREPANCY_QTY = 30;

// Twin of rtvQualifies: a PO is on the RTV page while it is not Deleted and the
// GRN page says the goods came back -- refused whole, or at least
// RTV_MIN_DISCREPANCY_QTY short on receipt.
export const rtvQualifies = (po) => po != null && po.status !== 'Deleted'
  && (po.grn_status === RETURNED_TO_VENDOR || Number(po.discrepancy_qty || 0) >= RTV_MIN_DISCREPANCY_QTY);

// The columns after Status, which DN - Disposed clears. Twin of AFTER_STATUS.
// All but the Note: the row's own remark, which Disposed leaves alone.
export const AFTER_STATUS = ['inward_courier_id', 'inward_tracking_id', 'delivered', 'delivery_date',
  'cn_number', 'cn_date', 'checked_by'];

// Twin of NOTE_MAX in rtv.controller.js -- the Note is prose, so only capped.
export const NOTE_MAX = 1000;

// Twin of CN_RULES_ENFORCED in rtv.service.js. The two Credit Note rules (RTV
// Booked needs a CN Number, a CN Number needs its CN Date) are OFF for now at
// the client's request (2026-11-22) and will come back: flip both flags.
export const CN_RULES_ENFORCED = false;

const ALNUM = /^[A-Za-z0-9-]+$/;
const TEXT_MAX = 50;
const blank = (v) => v == null || String(v).trim() === '';

const refError = (value, label) => {
  if (blank(value)) return null;
  const s = String(value).trim();
  if (!ALNUM.test(s)) return `${label} must be alphanumeric (dashes allowed)`;
  if (s.length > TEXT_MAX) return `${label} must be ${TEXT_MAX} characters or less`;
  return null;
};

// Mirrors the server's PATCH rules, in column order, so the first message here
// is the one the server would return. `row` is the merged row as it will save.
export function rtvRowError(row) {
  const dnErr = refError(row.dn_number, 'RTV / DN');
  if (dnErr) return dnErr;
  const trkErr = refError(row.inward_tracking_id, 'Inward Tracking ID');
  if (trkErr) return trkErr;
  const cnErr = refError(row.cn_number, 'Credit Note Number');
  if (cnErr) return cnErr;
  if (String(row.note ?? '').trim().length > NOTE_MAX) return `Note must be ${NOTE_MAX} characters or less`;
  if (row.status === DN_DISPOSED) return null;
  if (row.delivered === 'Yes' && blank(row.delivery_date)) return 'Delivery Date is required when Delivered is Yes';
  if (CN_RULES_ENFORCED && row.status === RTV_BOOKED && blank(row.cn_number)) return 'Credit Note Number is required when the status is RTV Booked';
  if (CN_RULES_ENFORCED && !blank(row.cn_number) && blank(row.cn_date)) return 'CN Date is required when a Credit Note Number is entered';
  return null;
}
