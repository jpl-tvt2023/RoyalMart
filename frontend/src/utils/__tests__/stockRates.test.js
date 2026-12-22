import { describe, expect, test } from 'vitest';
import { RATE_MAX, rateError, rupees, rateRupees, rateLabel } from '../stockRates';

// Pins the client twin of backend/src/services/stockRates.service.js to the
// same values and messages backend tests/stockValue.test.js asserts.
describe('stock rates (mirror of the backend)', () => {
  test('bounds', () => {
    expect(RATE_MAX).toBe(10000000);
  });

  test('rateError, with the server\'s messages', () => {
    expect(rateError('')).toBe('Rate is required');
    expect(rateError(null)).toBe('Rate is required');
    expect(rateError('abc')).toBe('Rate must be a number >= 0');
    expect(rateError('-1')).toBe('Rate must be a number >= 0');
    expect(rateError(RATE_MAX + 1)).toBe(`Rate cannot be more than ${RATE_MAX}`);
    expect(rateError('0')).toBeNull();
    expect(rateError(' 2.75 ')).toBeNull();
    expect(rateError('1.125')).toBeNull();
  });

  test('no decimal limit (client 2026-12-22): any decimals are a valid rate', () => {
    expect(rateError('1.2345')).toBeNull();
    expect(rateError('0.0825')).toBeNull();
    expect(rateError('12.123456789')).toBeNull();
  });

  test('amounts: rupees to paise (client only)', () => {
    expect(rupees(123456)).toBe('₹1,23,456');
    expect(rupees(12.5)).toBe('₹12.50');
    expect(rupees(61.725)).toBe('₹61.73');
    expect(rupees(null)).toBe('—');
  });

  test('rates: exactly as stored, never rounded (client only)', () => {
    expect(rateLabel(250, 'doz')).toBe('₹250 / doz');
    expect(rateLabel(12.5, 'pcs')).toBe('₹12.50 / pcs');
    expect(rateLabel(12.345, 'pc')).toBe('₹12.345 / pc');
    expect(rateLabel(0.0825, 'pc')).toBe('₹0.0825 / pc');
    expect(rateLabel(123456.789, 'kg')).toBe('₹1,23,456.789 / kg');
    expect(rateLabel(12.3456, '')).toBe('₹12.3456');
    expect(rateRupees(1.5e-7)).toBe('₹0.00000015');
    expect(rateRupees(0)).toBe('₹0');
    expect(rateLabel(null, 'doz')).toBe('—');
  });
});
