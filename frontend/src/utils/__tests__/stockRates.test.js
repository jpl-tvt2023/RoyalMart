import { describe, expect, test } from 'vitest';
import { RATE_DECIMALS, RATE_MAX, rateError, rupees, rateLabel } from '../stockRates';

// Pins the client twin of backend/src/services/stockRates.service.js to the
// same values and messages backend tests/stockValue.test.js asserts.
describe('stock rates (mirror of the backend)', () => {
  test('bounds', () => {
    expect(RATE_DECIMALS).toBe(3);
    expect(RATE_MAX).toBe(10000000);
  });

  test('rateError, with the server\'s messages', () => {
    expect(rateError('')).toBe('Rate is required');
    expect(rateError(null)).toBe('Rate is required');
    expect(rateError('abc')).toBe('Rate must be a number >= 0');
    expect(rateError('-1')).toBe('Rate must be a number >= 0');
    expect(rateError(RATE_MAX + 1)).toBe(`Rate cannot be more than ${RATE_MAX}`);
    expect(rateError('1.2345')).toBe(`Rate can have at most ${RATE_DECIMALS} decimal places`);
    expect(rateError('0')).toBeNull();
    expect(rateError(' 2.75 ')).toBeNull();
    expect(rateError('1.125')).toBeNull();
  });

  test('rupee formatting (client only)', () => {
    expect(rupees(123456)).toBe('₹1,23,456');
    expect(rupees(12.5)).toBe('₹12.50');
    expect(rupees(null)).toBe('—');
    expect(rateLabel(250, 'doz')).toBe('₹250 / doz');
    expect(rateLabel(null, 'doz')).toBe('—');
  });
});
