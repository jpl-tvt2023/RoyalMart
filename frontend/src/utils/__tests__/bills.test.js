import { describe, expect, test } from 'vitest';
import { billRows, joinBills, billsToSave, billsInLine } from '../bills';

const A = { no: '1497/RM/26-27', date: '2026-10-12' };
const B = { no: '1576/RM/26-27', date: '2026-10-19' };

describe('a PO\'s bills, one per line', () => {
  test('stored values become rows and back, one or several', () => {
    expect(billRows(null, null)).toEqual([{ no: '', date: '' }]);
    expect(billRows(A.no, A.date)).toEqual([A]);
    const two = joinBills([A, B]);
    expect(two).toEqual({ bill_no: '1497/RM/26-27\n1576/RM/26-27', bill_date: '2026-10-12\n2026-10-19' });
    expect(billRows(two.bill_no, two.bill_date)).toEqual([A, B]);
    // A line just added keeps its place on both sides.
    expect(billRows(`${A.no}\n`, `${A.date}\n`)).toEqual([A, { no: '', date: '' }]);
  });

  test('what is saved: trimmed, empty lines left out, blank when nothing is left', () => {
    expect(billsToSave([{ no: ` ${A.no} `, date: A.date }])).toEqual({ values: { bill_no: A.no, bill_date: A.date } });
    expect(billsToSave([A, { no: '', date: '' }, B])).toEqual({ values: joinBills([A, B]) });
    expect(billsToSave([{ no: '', date: A.date }])).toEqual({ values: { bill_no: null, bill_date: null } });
  });

  test('what is refused before it is sent', () => {
    expect(billsToSave([{ no: A.no, date: '' }]).error).toBe('Bill date is required when setting a bill no');
    expect(billsToSave([A, { no: B.no, date: '' }]).error).toBe('Each bill no needs its own bill date');
    expect(billsToSave([A, { no: '', date: B.date }]).error).toBe('Enter the bill no for each bill date, or remove the line');
    expect(billsToSave([{ no: A.no, date: '0026-10-12' }]).error).toBe('Bill date has an invalid year');
    expect(billsToSave([A, { no: A.no, date: B.date }]).error).toBe('The same bill no is entered twice');
  });

  test('in a sentence or a spreadsheet cell they are separated by commas', () => {
    expect(billsInLine(joinBills([A, B]).bill_no)).toBe('1497/RM/26-27, 1576/RM/26-27');
    expect(billsInLine(A.no)).toBe(A.no);
    expect(billsInLine(null)).toBe('');
  });
});
