// Non-component helpers for the Stock page and Stock Setup. Kept out of the
// .jsx files so those export only components (react-refresh).
import * as XLSX from 'xlsx';
import { SECTIONS } from '../../utils/stockStatus';

export const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 }));

export const qty = (n, unit) => (n == null ? '—' : `${fmt(n)}${unit ? ` ${unit}` : ''}`);

export const packsText = (n) => `${fmt(n)} pack${n !== 1 ? 's' : ''}`;

// Raw products count PIECES; the stickers on them are mostly dozens, so the
// dozens are shown beside the pieces.
export const dozensOf = (pieces) => Math.round((Number(pieces) || 0) / 12 * 100) / 100;

export const orderNo = (id) => String(id).padStart(3, '0');

export const toastMessage = (err, fallback) => err.response?.data?.message || fallback;

// A floor with no warehouse is a choice of its own in the Warehouse list.
export const warehouseKey = (id) => (id == null ? 'none' : String(id));

// The articles behind a row: a raw product's linked ones, else the row itself.
export const articlesOf = (row) => (row.kind === 'raw' ? row.articles : [row]);

const sum = (list, key) => list.reduce((n, r) => n + (r[key] || 0), 0);
const sectionAt = (row) => SECTIONS.findIndex((s) => s.key === row.section);

// One article with only the floors of one warehouse -- null when none of it is,
// or went out, there. What open POs need belongs to no one warehouse, so need,
// after and status go.
function inWarehouse(article, warehouse) {
  const floors = article.floors.filter((f) => warehouseKey(f.warehouse_id) === warehouse);
  if (!floors.length) return null;
  const { need: _need, after: _after, status: _status, min_stock: _min, pos: _pos, ...rest } = article;
  return {
    ...rest,
    floors,
    packs: sum(floors, 'packs'),
    qty: sum(floors, 'qty'),
    out_packs: sum(floors, 'out_packs'),
    out_qty: sum(floors, 'out_qty'),
    ...('value' in article && { value: article.rate == null ? null : sum(floors, 'value') }),
  };
}

// The rows for the warehouse and search picked, in every section (the chips
// count them). With a warehouse, raw products open up into their articles.
export function findRows(rows, { warehouse = '', search = '' } = {}) {
  const list = warehouse
    ? rows.flatMap(articlesOf).map((a) => inWarehouse(a, warehouse)).filter(Boolean)
      .sort((a, b) => sectionAt(a) - sectionAt(b) || a.label.localeCompare(b.label))
    : rows;
  const needle = search.trim().toLowerCase();
  if (!needle) return list;
  const text = (r) => [r.label, r.category, ...articlesOf(r).map((a) => a.label)].join(' ').toLowerCase();
  return list.filter((r) => text(r).includes(needle));
}

// What the rows shown add up to. Quantities are in different units, so only
// packs and rupees can be.
export function totalsOf(rows) {
  const articles = rows.flatMap(articlesOf);
  return {
    packs: sum(articles, 'packs'),
    value: sum(articles, 'value'),
    unpriced: articles.filter((a) => a.packs > 0 && a.value == null).length,
  };
}

// The house XLSX helper, local to this page like every other copy
// (frontend/CLAUDE.md). Columns take a `key` or a `get(row)`, and their own wch.
export function downloadRows(filename, columns, rows) {
  const header = columns.map((c) => c.header);
  const data = rows.map((r) => columns.map((c) => {
    const v = c.get ? c.get(r) : r[c.key];
    return v == null ? '' : v;
  }));
  const ws = XLSX.utils.aoa_to_sheet([header, ...data]);
  ws['!cols'] = columns.map((c) => ({ wch: c.wch || 20 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Stock');
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  XLSX.writeFile(wb, `${filename}-${stamp}.xlsx`);
}
