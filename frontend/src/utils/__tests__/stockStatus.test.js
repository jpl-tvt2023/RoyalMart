import { describe, expect, test } from 'vitest';
import {
  STOCK_STATUS, MIN_STOCK_DECIMALS, MIN_STOCK_MAX, RAW_MATERIAL_CATEGORY,
  stockStatusOf, minStockError, toPieces, rawLinkError,
} from '../stockStatus';

// Pins the client twin of backend/src/services/stockStatus.service.js to the
// same values and messages backend tests/stockStatus.test.js asserts.
describe('stock status (mirror of the backend)', () => {
  test('statuses: minimum only, no overstock', () => {
    expect(STOCK_STATUS).toEqual({ SHORT: 'Short', BELOW_MIN: 'Below minimum', OK: 'OK' });
    expect(RAW_MATERIAL_CATEGORY).toBe('Raw Material');
  });

  test('stockStatusOf', () => {
    expect(stockStatusOf(-1, null)).toBe('Short');
    expect(stockStatusOf(-1, 0)).toBe('Short');
    expect(stockStatusOf(0, null)).toBe('OK');
    expect(stockStatusOf(-0.004, null)).toBe('OK');
    expect(stockStatusOf(50, 100)).toBe('Below minimum');
    expect(stockStatusOf(100, 100)).toBe('OK');
    expect(stockStatusOf(1e9, 100)).toBe('OK');
    expect(stockStatusOf(5, '')).toBe('OK');
  });

  test("minStockError, with the server's messages", () => {
    expect(MIN_STOCK_DECIMALS).toBe(3);
    expect(MIN_STOCK_MAX).toBe(100000000);
    expect(minStockError('')).toBeNull();
    expect(minStockError(null)).toBeNull();
    expect(minStockError('0')).toBeNull();
    expect(minStockError('12.125')).toBeNull();
    expect(minStockError('abc')).toBe('Minimum must be a number >= 0');
    expect(minStockError('-1')).toBe('Minimum must be a number >= 0');
    expect(minStockError(MIN_STOCK_MAX + 1)).toBe(`Minimum cannot be more than ${MIN_STOCK_MAX}`);
    expect(minStockError('1.2345')).toBe('Minimum can have at most 3 decimal places');
  });

  test('toPieces: dozens x 12, pieces as they are, anything else has none', () => {
    expect(toPieces(5, 'doz')).toBe(60);
    expect(toPieces(2.5, 'Dozen')).toBe(30);
    expect(toPieces(7, 'pcs')).toBe(7);
    expect(toPieces(3, 'Taga')).toBeNull();
    expect(toPieces(3, 'kg')).toBeNull();
  });

  test('rawLinkError', () => {
    expect(rawLinkError({ category: 'Raw Material', unit_metric: 'doz' })).toBeNull();
    expect(rawLinkError({ category: 'raw material', unit_metric: 'pcs' })).toBeNull();
    expect(rawLinkError({ category: 'Raw Material', unit_metric: 'Taga' }))
      .toBe('Only articles counted in dozens or pieces can count as a raw product');
    expect(rawLinkError({ category: 'Packaging', unit_metric: 'pcs' })).toBe('Only Raw Material articles can count as a raw product');
    expect(rawLinkError({ category: 'Others', unit_metric: 'pcs' })).toBe('Only Raw Material articles can count as a raw product');
  });
});
