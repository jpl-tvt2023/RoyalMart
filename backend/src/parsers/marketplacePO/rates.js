// What a marketplace PO says a line costs, as every parser returns it:
//   rate     per unit, before tax
//   gst_pct  the GST rate in percent, null where the file does not print one
// Kept for RAMS, which compares a PO with the Tally invoice that billed it.
// ROMS NEVER DISPLAYS EITHER (migration 116): no page, download or audit entry.

// India's GST rates. A percentage worked back from rounded rupees (a tax of
// 7.86 on 157.14 is 5.002%) is snapped to the one it stands for.
const GST_SLABS = [0, 5, 12, 18, 28, 40];
const SLAB_TOLERANCE = 0.2;

const round = (n, places) => Number(n.toFixed(places));

/** The GST rate of a line from its printed parts: CGST + SGST + IGST (+ CESS). */
function gstFromParts(...parts) {
  const nums = parts.map(p => parseFloat(p));
  return nums.every(Number.isFinite) ? round(nums.reduce((a, b) => a + b, 0), 2) : null;
}

/** The GST rate a tax amount on a before-tax amount stands for. */
function gstFromAmounts(tax, beforeTax) {
  if (!(tax >= 0) || !(beforeTax > 0)) return null;
  const raw = (100 * tax) / beforeTax;
  const slab = GST_SLABS.find(s => Math.abs(s - raw) <= SLAB_TOLERANCE);
  return slab ?? round(raw, 2);
}

/** A rate or percentage as it is stored: a number that is not negative, else null. */
function storedRate(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? round(n, 6) : null;
}

module.exports = { gstFromParts, gstFromAmounts, storedRate };
