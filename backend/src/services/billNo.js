// Builty Bill No -- the Tally sales invoice number a marketplace PO was billed
// on. Globally unique while set (partial UNIQUE index, migration 024).
//
// RAMS writes Tally's numbers into ROMS exactly as Tally prints them --
// 607/RM/26-27 -- so '/' is allowed alongside letters, digits and dashes. The
// whole number is also what keeps the UNIQUE index honest across years: the
// bare serial staff used to type (607) comes round again every April.
//
// A PO can be billed on several invoices: bill_no then holds one number per
// line, and bill_date the date of each on the same line. One bill is stored
// exactly as it always was. The UNIQUE index only sees the whole value, so
// that each single number is on one PO is billNoConflicts' job -- asked again
// inside the write transaction, where no other save can slip in between.
//
// One rule for both writers: the Builty PATCH (orderSummary.controller.js) and
// the Tally auto-fill (integration.controller.js). Neither may accept a number
// the other would refuse.
const { isValidDateString } = require('../utils/dateValidation');

const BILLS_MAX = 10;
const BILL_NO_RE = /^[A-Za-z0-9/-]+$/;
const BILL_NO_MESSAGE = 'Bill no may contain only letters, digits, dashes and slashes';

// bill_no or bill_date -> its lines, trimmed, without the blank ones.
const billLines = (value) => String(value ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
// What a writer sent -> what is stored: one per line, or null for blank.
const storedBills = (value) => billLines(value).join('\n') || null;
// For a sentence: "1497/RM/26-27, 1576/RM/26-27".
const billsText = (value) => billLines(value).join(', ');

// A stored bill no (one or several) -> error string or null.
function billNoError(billNo) {
  const bills = billLines(billNo);
  if (!bills.length || !bills.every((b) => BILL_NO_RE.test(b))) return BILL_NO_MESSAGE;
  if (bills.length > BILLS_MAX) return `A PO takes at most ${BILLS_MAX} bill nos`;
  const twice = bills.find((b, i) => bills.indexOf(b) !== i);
  return twice ? `Bill no "${twice}" is entered twice` : null;
}

// The dates that go with `billNo`, one per bill -> error string or null.
function billDateError(billNo, billDate) {
  const bills = billLines(billNo).length;
  const dates = billLines(billDate);
  if (!dates.length) return 'Bill date is required when setting a bill no';
  if (!dates.every(isValidDateString)) return 'Invalid bill_date format (expected YYYY-MM-DD)';
  if (dates.length !== bills) return `Each bill no needs its own bill date (${bills} bill no${bills === 1 ? '' : 's'}, ${dates.length} date${dates.length === 1 ? '' : 's'})`;
  return null;
}

// Live POs other than `poId` already carrying any of the bills in `billNo`,
// alone or among several; `bill` is the number they share. A Deleted PO keeps
// its bill no but is no longer a conflict here.
async function billNoConflicts(client, billNo, poId) {
  const bills = billLines(billNo);
  if (!bills.length) return [];
  const { rows } = await client.execute({
    sql: `SELECT po_id, vendor, vendor_po_id, bill_no FROM marketplace_pos
           WHERE bill_no IS NOT NULL AND po_id != ? AND status <> 'Deleted'
             AND (${bills.map(() => 'instr(char(10) || bill_no || char(10), char(10) || ? || char(10)) > 0').join(' OR ')})`,
    args: [poId, ...bills],
  });
  return rows.map((r) => ({
    po_id: r.po_id, vendor: r.vendor, vendor_po_id: r.vendor_po_id, bill: billLines(r.bill_no).find((b) => bills.includes(b)),
  }));
}

const isBillNoUniqueViolation = (err) => Boolean(err && err.message
  && err.message.includes('UNIQUE constraint failed: marketplace_pos.bill_no'));

module.exports = {
  BILL_NO_RE, BILL_NO_MESSAGE, BILLS_MAX, billLines, storedBills, billsText, billNoError, billDateError, billNoConflicts, isBillNoUniqueViolation,
};
