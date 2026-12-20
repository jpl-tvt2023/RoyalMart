// Non-component helpers for the Stock Status page (migration 114). Kept out of
// the .jsx files so those export only components (react-refresh).
import * as XLSX from 'xlsx';

export const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 }));

export const qty = (n, unit) => (n == null ? '—' : `${fmt(n)}${unit ? ` ${unit}` : ''}`);

// Raw products count PIECES; the stickers on them are mostly dozens, so the
// dozens are shown beside the pieces.
export const dozensOf = (pieces) => Math.round((Number(pieces) || 0) / 12 * 100) / 100;

export const orderNo = (id) => String(id).padStart(3, '0');

export const toastMessage = (err, fallback) => err.response?.data?.message || fallback;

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
  XLSX.utils.book_append_sheet(wb, ws, 'Stock Status');
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  XLSX.writeFile(wb, `${filename}-${stamp}.xlsx`);
}
