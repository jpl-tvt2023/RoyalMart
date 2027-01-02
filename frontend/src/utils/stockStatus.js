// STOCK STATUS (migration 114, client 2026-12-20): the stock we hold (live since
// 2027-01-02) set against what OPEN marketplace POs still need.
//
// MIRROR of backend/src/services/stockStatus.service.js -- the server works the
// status out and enforces the minimum, this gives the inline Minimum input
// instant feedback, and both reject the same input with the SAME message.
// Change one side, change the other: backend tests/stockStatus.test.js and
// src/utils/__tests__/stockStatus.test.js assert the same values.

import { umKind, PIECES_PER_DOZEN, EPSILON } from './stitching';

// Minimum only, by the client's choice -- no item is ever called overstocked.
export const STOCK_STATUS = { SHORT: 'Short', BELOW_MIN: 'Below minimum', OK: 'OK' };

export const MIN_STOCK_DECIMALS = 3;
export const MIN_STOCK_MAX = 100000000;

const isBlank = (v) => v == null || String(v).trim() === '';

// Short: the open POs need more than we hold. Below minimum: what is left after
// them is under the minimum. Otherwise OK -- including when no minimum is set.
export function stockStatusOf(after, min) {
  const left = Number(after) || 0;
  if (left < -EPSILON) return STOCK_STATUS.SHORT;
  if (min != null && min !== '' && left < Number(min) - EPSILON) return STOCK_STATUS.BELOW_MIN;
  return STOCK_STATUS.OK;
}

const tooManyDecimals = (n) =>
  Math.abs(Math.round(n * 10 ** MIN_STOCK_DECIMALS) - n * 10 ** MIN_STOCK_DECIMALS) > 1e-6;

// null when the minimum is fine, else the message. Blank is fine: it clears it.
export function minStockError(value) {
  if (isBlank(value)) return null;
  const n = Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return 'Minimum must be a number >= 0';
  if (n > MIN_STOCK_MAX) return `Minimum cannot be more than ${MIN_STOCK_MAX}`;
  if (tooManyDecimals(n)) return `Minimum can have at most ${MIN_STOCK_DECIMALS} decimal places`;
  return null;
}

// What an article's quantity is in PIECES -- or null when its unit is neither
// dozens nor pieces, which is exactly when it may not count as a raw product.
export function toPieces(qty, unit) {
  const kind = umKind(unit);
  const n = Number(qty) || 0;
  if (kind === 'dozen') return Math.round(n * PIECES_PER_DOZEN * 1000) / 1000;
  if (kind === 'piece') return n;
  return null;
}

// Only Raw Material articles counted in dozens or pieces can be stock of a raw
// product. null when the link is fine, else the message.
export const RAW_MATERIAL_CATEGORY = 'Raw Material';
export function rawLinkError(article) {
  if (String(article?.category ?? '').trim().toLowerCase() !== RAW_MATERIAL_CATEGORY.toLowerCase()) {
    return 'Only Raw Material articles can count as a raw product';
  }
  if (toPieces(0, article?.unit_metric) == null) {
    return 'Only articles counted in dozens or pieces can count as a raw product';
  }
  return null;
}

// ---- Client-only helpers (no backend twin) ---------------------------------

export const STATUS_BADGE = { [STOCK_STATUS.SHORT]: 'red', [STOCK_STATUS.BELOW_MIN]: 'orange', [STOCK_STATUS.OK]: 'green', 'Not linked': 'gray' };

// The page's sections, in chip order.
export const SECTIONS = [
  { key: 'raw', label: 'Raw Material' },
  { key: 'packaging', label: 'Packaging' },
  { key: 'barcode', label: 'Barcode' },
  { key: 'others', label: 'Others' },
];
