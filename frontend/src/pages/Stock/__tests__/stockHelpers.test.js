import { describe, expect, test } from 'vitest';
import { findRows, totalsOf } from '../stockHelpers';

const floor = (id, warehouseId, packs, qty, more = {}) => ({
  floor_id: id, floor_name: `Floor ${id}`, warehouse_id: warehouseId, warehouse_name: warehouseId && `W${warehouseId}`,
  packs, qty, out_packs: 0, out_qty: 0, ...more,
});

const hanky = {
  kind: 'article', id: 1, section: 'raw', label: 'Hanky · 1200', category: 'Raw Material', unit: 'doz',
  packs: 3, qty: 15, out_packs: 0, out_qty: 0, rate: 10, value: 150,
  floors: [floor(1, 1, 2, 10, { value: 100 }), floor(2, 2, 1, 5, { value: 50 })],
};
const raw = {
  kind: 'raw', id: 1, section: 'raw', label: 'Handkerchief White', category: 'Raw product', unit: 'pcs',
  packs: 3, qty: 180, need: 60, after: 120, status: 'OK', pos: [], value: 150, articles: [hanky],
};
const box = {
  kind: 'article', id: 2, section: 'packaging', label: 'Box', category: 'Packaging', unit: 'pcs',
  packs: 1, qty: 100, out_packs: 1, out_qty: 100, need: 300, after: -200, status: 'Short', min_stock: null, pos: [], rate: null, value: null,
  floors: [floor(1, 1, 1, 100, { value: null }), floor(3, null, 0, 0, { out_packs: 1, out_qty: 100, value: null })],
};
const rows = [raw, box];

describe('findRows', () => {
  test('nothing picked: the rows as they came', () => {
    expect(findRows(rows)).toBe(rows);
  });

  test('search finds a raw product by an article linked to it', () => {
    expect(findRows(rows, { search: '  1200 ' })).toEqual([raw]);
    expect(findRows(rows, { search: 'packaging' })).toEqual([box]);
    expect(findRows(rows, { search: 'nothing' })).toEqual([]);
  });

  test('a warehouse: its floors only, articles instead of raw products, no need', () => {
    const list = findRows(rows, { warehouse: '2' });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'article', id: 1, packs: 1, qty: 5, value: 50, floors: [{ floor_id: 2 }] });

    const first = findRows(rows, { warehouse: '1' });
    expect(first.map((r) => [r.id, r.packs, r.qty, r.value])).toEqual([[1, 2, 10, 100], [2, 1, 100, null]]);
    for (const r of first) {
      for (const k of ['need', 'after', 'status', 'pos', 'min_stock']) expect(r).not.toHaveProperty(k);
    }
  });

  test('a floor with no warehouse is a choice of its own', () => {
    expect(findRows(rows, { warehouse: 'none' })).toMatchObject([{ id: 2, packs: 0, out_packs: 1 }]);
  });

  test('without rupees from the server there is no value either', () => {
    const { value: _v, rate: _r, ...plain } = hanky;
    expect(findRows([plain], { warehouse: '1' })[0]).not.toHaveProperty('value');
  });
});

test('totalsOf: packs and rupees, and how many articles have no rate', () => {
  expect(totalsOf(rows)).toEqual({ packs: 4, value: 150, unpriced: 1 });
  expect(totalsOf([])).toEqual({ packs: 0, value: 0, unpriced: 0 });
});
