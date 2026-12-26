import { describe, test, expect, beforeEach } from 'vitest';
import {
  enqueue, nextBatch, removeSent, loadQueue, saveQueue, ownResend, istDay, rememberAnswers, knownAnswer,
  QUEUE_KEY, SEND_MAX,
} from '../scanQueue';

// The station's pending-scan queue (stock counts, migrations 102, 103): scans
// are queued, sent in groups, and survive a reload. Re-sending is safe
// server-side (one scan per sticker per day), so the queue only has to never
// LOSE one. The server picks the day, so an item carries no count.

const scan = (key, over = {}) => ({ floor_id: 10, operator: 'Suresh', key, ...over });

describe('enqueue', () => {
  test('adds a scan, and skips a key already waiting', () => {
    let { queue, added } = enqueue([], scan('48213907'));
    expect(added).toBe(true);
    ({ queue, added } = enqueue(queue, scan('48213907', { floor_id: 11 })));
    expect(added).toBe(false);
    expect(queue).toEqual([scan('48213907')]);
  });

  test('keeps only floor, operator and key', () => {
    const { queue } = enqueue([], { ...scan('48213907'), count_id: 4, extra: true });
    expect(queue).toEqual([scan('48213907')]);
  });
});

describe('nextBatch / removeSent', () => {
  test('groups the oldest scan with others of the same floor and operator', () => {
    const q = [scan('11111111'), scan('22222222', { floor_id: 11 }), scan('33333333'), scan('44444444', { operator: 'Ravi' })];
    expect(nextBatch(q)).toEqual({ floor_id: 10, operator: 'Suresh', keys: ['11111111', '33333333'] });
    const left = removeSent(q, nextBatch(q));
    expect(left.map((s) => s.key)).toEqual(['22222222', '44444444']);
    expect(nextBatch(left).floor_id).toBe(11);
  });

  test('caps a batch, and returns null when empty', () => {
    const q = Array.from({ length: SEND_MAX + 5 }, (_, i) => scan(String(10000000 + i)));
    expect(nextBatch(q).keys).toHaveLength(SEND_MAX);
    expect(nextBatch([])).toBeNull();
  });
});

describe('loadQueue / saveQueue', () => {
  beforeEach(() => localStorage.clear());

  test('round-trips through localStorage, and clears the key when empty', () => {
    saveQueue([scan('48213907')]);
    expect(loadQueue()).toEqual([scan('48213907')]);
    saveQueue([]);
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();
  });

  test('ignores junk in storage', () => {
    localStorage.setItem(QUEUE_KEY, 'not json');
    expect(loadQueue()).toEqual([]);
    localStorage.setItem(QUEUE_KEY, JSON.stringify([scan('48213907'), { key: '1' }, null, scan('12', {})]));
    expect(loadQueue()).toEqual([scan('48213907')]);
  });

  test('items left by the old station (with a count_id) still load, once per key', () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify([
      { count_id: 3, ...scan('48213907') },
      { count_id: 4, ...scan('48213907') },
      { count_id: 4, ...scan('55555555') },
    ]));
    expect(loadQueue()).toEqual([scan('48213907'), scan('55555555')]);
  });
});

// A send that timed out may still have committed: its re-send then comes back
// already_counted by the same operator, and is this device's own scan.
describe('ownResend', () => {
  const repeat = (over = {}) => ({ key: '48213907', status: 'already_counted', scanned_by: 'Suresh', ...over });
  const retried = new Set(['48213907']);

  test('own re-send of a timed-out scan', () => {
    expect(ownResend(repeat(), 'Suresh', retried)).toBe(true);
  });

  test('another operator got there first', () => {
    expect(ownResend(repeat({ scanned_by: 'Ravi' }), 'Suresh', retried)).toBe(false);
  });

  test('a key that was never retried is a real repeat', () => {
    expect(ownResend(repeat(), 'Suresh', new Set())).toBe(false);
  });

  test('a counted result is not a re-send', () => {
    expect(ownResend(repeat({ status: 'counted' }), 'Suresh', retried)).toBe(false);
  });

  test('names compare as the server stores them (trimmed, spaces collapsed)', () => {
    expect(ownResend(repeat({ scanned_by: 'Ram Kumar' }), '  Ram   Kumar ', retried)).toBe(true);
  });
});

// A key the server has answered today is never sent again from this device:
// the answer cannot change until midnight (one scan per pack per day).
describe('rememberAnswers / knownAnswer / istDay', () => {
  const pack = { vendor_name: 'Amol Labels', label_no: 5, label_count: 15 };
  const DAY = '2026-12-18';

  test('istDay is the date in IST', () => {
    expect(istDay(Date.parse('2026-12-17T19:00:00Z'))).toBe('2026-12-18');
    expect(istDay(Date.parse('2026-12-17T18:00:00Z'))).toBe('2026-12-17');
  });

  test('a counted pack is remembered as the server would answer a second scan', () => {
    const known = rememberAnswers(new Map(), [
      { key: '48213907', status: 'counted', pack, moved_from: null, scanned_at: '2026-12-18 05:56:48', scanned_by: 'Rahul' },
    ], 'Panchal 1st Floor', DAY);
    expect(knownAnswer(known, '48213907', DAY)).toEqual({
      key: '48213907', status: 'already_counted', pack, counted_on: 'Panchal 1st Floor',
      scanned_at: '2026-12-18 05:56:48', scanned_by: 'Rahul',
    });
  });

  test('already_counted and unknown answers are kept as they came', () => {
    const repeat = { key: '11111111', status: 'already_counted', pack, counted_on: 'Swastik 1st Floor', scanned_at: 'x', scanned_by: 'Leela' };
    const unknown = { key: '22222222', status: 'unknown' };
    const known = rememberAnswers(new Map(), [repeat, unknown], 'Panchal 1st Floor', DAY);
    expect(knownAnswer(known, '11111111', DAY)).toBe(repeat);
    expect(knownAnswer(known, '22222222', DAY)).toBe(unknown);
  });

  test('returns a new Map and leaves the given one alone', () => {
    const before = new Map();
    const after = rememberAnswers(before, [{ key: '33333333', status: 'unknown' }], 'F', DAY);
    expect(before.size).toBe(0);
    expect(after.size).toBe(1);
  });

  test('another day, or a key never answered, is not known', () => {
    const known = rememberAnswers(new Map(), [{ key: '33333333', status: 'unknown' }], 'F', DAY);
    expect(knownAnswer(known, '33333333', '2026-12-19')).toBeNull();
    expect(knownAnswer(known, '44444444', DAY)).toBeNull();
    expect(knownAnswer(known, 33333333, DAY)).not.toBeNull(); // numbers match their string
  });
});
