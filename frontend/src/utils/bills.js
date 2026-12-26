// A PO's bills on the Builty page. Usually one; a PO billed on several invoices
// keeps one bill no per line, and the date of each on the same line of Bill
// Date (backend/src/services/billNo.js enforces it, this gives the message
// before the request).
import { isValidDateString } from './dateValidation';

export const BILLS_MAX = 10;

// The two stored values -> [{ no, date }], always at least one.
export function billRows(billNo, billDate) {
  const nos = String(billNo ?? '').split('\n');
  const dates = String(billDate ?? '').split('\n');
  return Array.from({ length: Math.max(nos.length, dates.length) }, (_, i) => ({ no: nos[i] ?? '', date: dates[i] ?? '' }));
}

// [{ no, date }] -> the two values, as they are being edited.
export const joinBills = (rows) => ({
  bill_no: rows.map((r) => r.no).join('\n'),
  bill_date: rows.map((r) => r.date).join('\n'),
});

// The edited rows -> { values } to save, or { error }. An empty line is left
// out, and clearing the only bill no clears its date.
export function billsToSave(rows) {
  const lines = rows.map((r) => ({ no: r.no.trim(), date: r.date.trim() }));
  const bills = lines.filter((r) => r.no);
  if (bills.length && lines.some((r) => !r.no && r.date)) return { error: 'Enter the bill no for each bill date, or remove the line' };
  if (bills.some((r) => !r.date)) return { error: bills.length > 1 ? 'Each bill no needs its own bill date' : 'Bill date is required when setting a bill no' };
  if (!bills.every((r) => isValidDateString(r.date))) return { error: 'Bill date has an invalid year' };
  if (new Set(bills.map((r) => r.no)).size < bills.length) return { error: 'The same bill no is entered twice' };
  if (!bills.length) return { values: { bill_no: null, bill_date: null } };
  return { values: joinBills(bills) };
}

// For a sentence or a spreadsheet cell: "1497/RM/26-27, 1576/RM/26-27".
export const billsInLine = (value) => String(value ?? '').split('\n').join(', ');
