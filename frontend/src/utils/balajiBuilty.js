// Balaji Builty field rules (migrations 108, 117).
//
// MIRRORS backend/src/services/balajiBuilty.service.js (and, for the Bill no
// format, backend/src/services/billNo.js) -- the server enforces, this gives
// the same answer before the request goes out. Change a rule or a message on
// one side and change it on the other: the messages are verbatim.
//
// Every field is typed by hand, except Status, which is Open or Closed. Vendor
// is the one required field. The rules run in column order, so both sides name
// the same field first.
import { isValidDateString } from './dateValidation';

// The editable columns, in the grid's order.
export const FIELDS = [
  'po_date', 'qty', 'vendor', 'party_name', 'vendor_po_id', 'city',
  'expiry_date', 'dispatch_date', 'courier', 'tracking_id', 'bill_no', 'bill_date', 'status',
];

export const LABELS = {
  po_date: 'Order Date',
  qty: 'Quantity',
  vendor: 'Vendor',
  party_name: 'Party Name',
  vendor_po_id: 'PO No.',
  city: 'City',
  expiry_date: 'Expiry Date',
  dispatch_date: 'Dispatch Date',
  courier: 'Courier',
  tracking_id: 'Tracking ID',
  bill_no: 'Bill no',
  bill_date: 'Bill Date',
  status: 'Status',
};

export const DATE_FIELDS = ['po_date', 'expiry_date', 'dispatch_date', 'bill_date'];
export const TEXT_MAX = 200;
export const QTY_MAX = 10000000;
// An entry is Open until staff close it (117).
export const STATUSES = ['Open', 'Closed'];
export const BILL_NO_RE = /^[A-Za-z0-9/-]+$/;
export const BILL_NO_MESSAGE = 'Bill no may contain only letters, digits, dashes and slashes';

const isBlank = (v) => v == null || String(v).trim() === '';

function fieldError(key, v) {
  const label = LABELS[key];
  if (key === 'vendor') {
    if (isBlank(v)) return 'Vendor is required';
  }
  if (isBlank(v)) return null;
  const s = String(v).trim();
  if (DATE_FIELDS.includes(key)) {
    return isValidDateString(s) ? null : `${label} is not a valid date`;
  }
  if (key === 'qty') {
    if (!/^\d+$/.test(s)) return 'Quantity must be a whole number, 0 or more';
    return Number(s) > QTY_MAX ? `Quantity must be at most ${QTY_MAX}` : null;
  }
  if (key === 'status') return STATUSES.includes(s) ? null : 'Status must be Open or Closed';
  if (s.length > TEXT_MAX) return `${label} must be at most ${TEXT_MAX} characters`;
  if (key === 'bill_no' && !BILL_NO_RE.test(s)) return BILL_NO_MESSAGE;
  return null;
}

// A whole entry (every field, as it will be saved) -> error string or null.
export function entryFieldsError(values) {
  const v = values || {};
  for (const key of FIELDS) {
    const err = fieldError(key, v[key]);
    if (err) return err;
  }
  if (!isBlank(v.bill_no) && isBlank(v.bill_date)) return 'Bill date is required when setting a bill no';
  return null;
}

// ---- Client only (no server twin) -------------------------------------------

// Fields the page no longer shows (client, 2026-12-19; Quantity came back on
// 2026-12-26). They stay in FIELDS, the database and the server, so old entries
// keep their values; the grid and the XLSX export use SHOWN_FIELDS instead, and
// never send them.
export const HIDDEN_FIELDS = ['party_name', 'vendor_po_id', 'expiry_date'];
export const SHOWN_FIELDS = FIELDS.filter((f) => !HIDDEN_FIELDS.includes(f));

// The add form's fields. Not Status: a new entry is always Open, set by the server.
export const FORM_FIELDS = SHOWN_FIELDS.filter((f) => f !== 'status');

// A blank entry, as form state.
export const emptyEntry = () => Object.fromEntries(FORM_FIELDS.map((f) => [f, '']));

// The free-text fields that suggest values used before, and the /options list
// each one draws on.
export const SUGGESTIONS = { vendor: 'vendors', party_name: 'party_names', city: 'cities', courier: 'couriers' };

// Codes, shown in a monospace font.
export const MONO_FIELDS = ['vendor_po_id', 'tracking_id', 'bill_no'];
