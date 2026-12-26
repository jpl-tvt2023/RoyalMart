import { describe, test, expect } from 'vitest';
import { round3 } from '../formatters';

describe('round3', () => {
  test('drops the floating point tail', () => {
    expect(round3(300 - 299.67)).toBe(0.33);
    expect(round3(0.1 + 0.2)).toBe(0.3);
  });

  test('keeps at most 3 decimal places', () => {
    expect(round3(0.156)).toBe(0.156);
    expect(round3(1.23456)).toBe(1.235);
  });

  test('adds no padding to a whole number, and reads a numeric string', () => {
    expect(String(round3(500))).toBe('500');
    expect(round3('62.50')).toBe(62.5);
  });

  test('leaves a blank blank', () => {
    expect(round3(null)).toBeNull();
    expect(round3(undefined)).toBeUndefined();
    expect(round3('')).toBe('');
  });
});
