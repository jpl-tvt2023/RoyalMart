// STOCK STATUS (migration 114, client 2026-12-20): the stock we held at the
// latest finished count (T-1) set against what OPEN marketplace POs still need.
//
// MIRROR of frontend/src/utils/stockStatus.js -- the server works the status
// out and enforces the minimum, the client's inline Minimum input gives instant
// feedback, and both reject the same input with the SAME message. Change one
// side, change the other: tests/stockStatus.test.js and
// src/utils/__tests__/stockStatus.test.js assert the same values.

const { umKind, PIECES_PER_DOZEN, EPSILON } = require('./stitching.service');

// Minimum only, by the client's choice -- no item is ever called overstocked.
const STOCK_STATUS = { SHORT: 'Short', BELOW_MIN: 'Below minimum', OK: 'OK' };

// The order a list is read in: what needs attention first.
const STATUS_RANK = { [STOCK_STATUS.SHORT]: 0, [STOCK_STATUS.BELOW_MIN]: 1, [STOCK_STATUS.OK]: 2 };

const MIN_STOCK_DECIMALS = 3;
const MIN_STOCK_MAX = 100000000;

const isBlank = (v) => v == null || String(v).trim() === '';

// Short: the open POs need more than we hold. Below minimum: what is left after
// them is under the minimum. Otherwise OK -- including when no minimum is set.
function stockStatusOf(after, min) {
  const left = Number(after) || 0;
  if (left < -EPSILON) return STOCK_STATUS.SHORT;
  if (min != null && min !== '' && left < Number(min) - EPSILON) return STOCK_STATUS.BELOW_MIN;
  return STOCK_STATUS.OK;
}

const tooManyDecimals = (n) =>
  Math.abs(Math.round(n * 10 ** MIN_STOCK_DECIMALS) - n * 10 ** MIN_STOCK_DECIMALS) > 1e-6;

// null when the minimum is fine, else the message. Blank is fine: it clears it.
function minStockError(value) {
  if (isBlank(value)) return null;
  const n = Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return 'Minimum must be a number >= 0';
  if (n > MIN_STOCK_MAX) return `Minimum cannot be more than ${MIN_STOCK_MAX}`;
  if (tooManyDecimals(n)) return `Minimum can have at most ${MIN_STOCK_DECIMALS} decimal places`;
  return null;
}

// The stored form: null for blank, else the number.
const normMinStock = (value) => (isBlank(value) ? null : Number(String(value).trim()));

// What an article's quantity is in PIECES, the unit the SKU recipes count raw
// products in -- or null when its unit is neither dozens nor pieces, which is
// exactly when an article may not count as a raw product.
function toPieces(qty, unit) {
  const kind = umKind(unit);
  const n = Number(qty) || 0;
  if (kind === 'dozen') return Math.round(n * PIECES_PER_DOZEN * 1000) / 1000;
  if (kind === 'piece') return n;
  return null;
}

// Only Raw Material articles counted in dozens or pieces can be stock of a raw
// product. Packaging and Barcode articles already match their SKU recipes by
// id, and Others (tape, bags, ribbon) are consumables no recipe names. null
// when the link is fine, else the message.
const RAW_MATERIAL_CATEGORY = 'Raw Material';
function rawLinkError(article) {
  if (String(article?.category ?? '').trim().toLowerCase() !== RAW_MATERIAL_CATEGORY.toLowerCase()) {
    return 'Only Raw Material articles can count as a raw product';
  }
  if (toPieces(0, article?.unit_metric) == null) {
    return 'Only articles counted in dozens or pieces can count as a raw product';
  }
  return null;
}

module.exports = {
  STOCK_STATUS, STATUS_RANK, MIN_STOCK_DECIMALS, MIN_STOCK_MAX, RAW_MATERIAL_CATEGORY,
  stockStatusOf, minStockError, normMinStock, toPieces, rawLinkError,
};
