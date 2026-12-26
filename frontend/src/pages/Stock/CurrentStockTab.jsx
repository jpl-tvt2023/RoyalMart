import { Fragment, useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { ChevronDown, Download } from 'lucide-react';
import Button from '../../components/ui/Button';
import { getStockSummary, listStockStickers } from '../../api/stock.api';
import { formatDate } from '../../utils/formatters';
import { articleText, fmt, toastMessage } from './stockHelpers';

// Current stock: ONE ROW PER ARTICLE with its totals (client 2026-12-20: no
// Floor column, no floor filter). Clicking a row shows how much of it is on
// each floor -- a pack sits on the floor of its latest day's scan. A sticker
// never scanned is in no figure here (client, 2026-12-16): it counts only from
// its first scan, which also gives it its floor. Packs move between floors as
// a matter of course (no "wrong floor" since 2026-11-27).
// Packs scanned today are In Stock already -- an evening delivery shows the
// moment it is scanned -- while Out moves only when a day finishes at midnight.
// Quantity is pack size x packs, so a part-used pack counts in full until its
// sticker stops being scanned.
//
// /api/stock/summary still answers per article AND floor; the grouping is done
// here, so the floor rows are on hand for the breakdown and the XLSX.
//
// ADMIN/OWNER get a Download XLSX: sheet "Stock" is this table (per article),
// "By floor" the per-floor rows behind it, and "Stickers" every pack behind
// them, one row per sticker WITH its key (/api/stock/keys, Admin-only --
// staff never see keys).

const COLS = 4;

// Local multi-sheet variant of the house XLSX helper (frontend/CLAUDE.md: the
// helper is duplicated per page by design). Each sheet is { name, columns,
// rows }; a column reads r[key], or get(r) when it has one.
function downloadSheets(filename, sheets) {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const header = s.columns.map((c) => c.header);
    const data = s.rows.map((r) => s.columns.map((c) => {
      const v = c.get ? c.get(r) : r[c.key];
      return v == null ? '' : v;
    }));
    const ws = XLSX.utils.aoa_to_sheet([header, ...data]);
    ws['!cols'] = s.columns.map((c) => ({ wch: c.wch || 20 }));
    XLSX.utils.book_append_sheet(wb, ws, s.name);
  }
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  XLSX.writeFile(wb, `${filename}-${stamp}.xlsx`);
}

// One row per article, its floors kept for the breakdown -- in the server's
// article order (category, item, variant), each article's floors by how much
// is on them, most first.
function byArticle(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.article_id)) {
      groups.set(r.article_id, {
        article_id: r.article_id, category: r.category, item_name: r.item_name, variant: r.variant, unit_metric: r.unit_metric,
        in_stock_packs: 0, in_stock_pcs: 0, out_last_packs: 0, out_last_pcs: 0, floors: [],
      });
    }
    const g = groups.get(r.article_id);
    g.in_stock_packs += r.in_stock_packs;
    g.in_stock_pcs += r.in_stock_pcs;
    g.out_last_packs += r.out_last_packs;
    g.out_last_pcs += r.out_last_pcs;
    g.floors.push(r);
  }
  for (const g of groups.values()) {
    g.floors.sort((a, b) => b.in_stock_pcs - a.in_stock_pcs || String(a.floor_name || '').localeCompare(String(b.floor_name || '')));
  }
  return [...groups.values()];
}

// Numbers stay numbers, so the sheet can be summed and filtered.
const STOCK_COLUMNS = [
  { header: 'Article', get: articleText, wch: 40 },
  { header: 'Floors', get: (r) => r.floors.filter((f) => f.in_stock_packs > 0).length, wch: 8 },
  { header: 'In stock (packs)', key: 'in_stock_packs', wch: 16 },
  { header: 'In stock (qty)', key: 'in_stock_pcs', wch: 16 },
  { header: 'Unit', key: 'unit_metric', wch: 8 },
  { header: 'Went Out on last count (packs)', key: 'out_last_packs', wch: 28 },
  { header: 'Went Out on last count (qty)', key: 'out_last_pcs', wch: 28 },
];

const BY_FLOOR_COLUMNS = [
  { header: 'Article', get: articleText, wch: 40 },
  { header: 'Floor', key: 'floor_name' },
  { header: 'In stock (packs)', key: 'in_stock_packs', wch: 16 },
  { header: 'In stock (qty)', key: 'in_stock_pcs', wch: 16 },
  { header: 'Unit', key: 'unit_metric', wch: 8 },
  { header: 'Went Out on last count (packs)', key: 'out_last_packs', wch: 28 },
  { header: 'Went Out on last count (qty)', key: 'out_last_pcs', wch: 28 },
];

const STATUS_TEXT = { in_stock: 'In stock', out: 'Went Out on last count' };

// Days are YYYY-MM-DD (IST), so they sort and filter as text in Excel.
const STICKER_COLUMNS = [
  { header: 'Key', key: 'label_key', wch: 12 },
  { header: 'Status', get: (s) => STATUS_TEXT[s.status] || s.status, wch: 22 },
  { header: 'Article', get: articleText, wch: 40 },
  { header: 'Floor', key: 'seen_floor_name' },
  { header: 'Vendor', key: 'vendor_name', wch: 24 },
  { header: 'Entry #', key: 'batch_id', wch: 9 },
  { header: 'Label', get: (s) => `${s.label_no} of ${s.label_count}`, wch: 10 },
  { header: 'Pack size', key: 'pack_size', wch: 10 },
  { header: 'Unit', key: 'unit_metric', wch: 8 },
  { header: 'Last seen', key: 'last_seen', wch: 12 },
  { header: 'First seen', key: 'first_seen', wch: 12 },
  { header: 'Went Out on', key: 'out_on', wch: 12 },
  { header: 'Stickered on', key: 'stickered_on', wch: 13 },
];

const withUnit = (n, unit) => `${fmt(n)}${unit ? ` ${unit}` : ''}`;
const outText = (packs, pcs, unit) => (packs ? `${fmt(packs)} (${withUnit(pcs, unit)})` : '—');

export default function CurrentStockTab({ isAdmin }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());

  useEffect(() => {
    getStockSummary()
      .then(setData)
      .catch((err) => toast.error(toastMessage(err, 'Could not load stock')))
      .finally(() => setLoading(false));
  }, []);

  const articles = byArticle(data?.rows || []);
  const t = data?.totals;

  const toggle = (id) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // All three sheets are fetched fresh at the same moment, so they agree with
  // each other (and the table is refreshed to match the file).
  const download = async () => {
    setExporting(true);
    try {
      const [summary, stickers] = await Promise.all([getStockSummary(), listStockStickers({})]);
      setData(summary);
      if (!summary.rows.length && !stickers.rows.length) { toast('Nothing to download yet'); return; }
      downloadSheets('current-stock', [
        { name: 'Stock', columns: STOCK_COLUMNS, rows: byArticle(summary.rows) },
        { name: 'By floor', columns: BY_FLOOR_COLUMNS, rows: summary.rows },
        { name: 'Stickers', columns: STICKER_COLUMNS, rows: stickers.rows },
      ]);
    } catch (err) {
      toast.error(toastMessage(err, 'Download failed'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      {data && (
        <div className="grid grid-cols-2 gap-3">
          <Tile label="In stock" value={`${fmt(t.in_stock_packs)} packs`} sub={`${fmt(t.in_stock_pcs)} pcs`} />
          <Tile label="Went Out on the last count" value={`${fmt(t.out_last_packs)} packs`} sub={`${fmt(t.out_last_pcs)} pcs`} />
        </div>
      )}

      <section className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap items-end justify-between gap-3 p-4 border-b border-gray-100">
          <p className="text-sm text-gray-600">
            {data?.latest_count
              ? <>Last full count: {formatDate(data.latest_count.count_date)}.</>
              : 'No day has finished yet — Out shows from the day after the first count.'}
            {data?.today && (
              <span className="ml-1 text-gray-500">
                {fmt(data.today.scanned)} pack{data.today.scanned !== 1 ? 's' : ''} scanned so far today (already in stock here).
              </span>
            )}
            <span className="ml-1 text-gray-500">Click an article for its floors.</span>
          </p>
          {isAdmin && (
            <Button
              variant="outline"
              onClick={download}
              loading={exporting}
              disabled={loading}
              title="Three sheets: this table, its floors, and every pack behind it with its sticker key (Admin/Owner only)"
            >
              <Download size={16} />Download XLSX
            </Button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3">Article</th>
                <th className="px-4 py-3 text-right">In stock (packs)</th>
                <th className="px-4 py-3 text-right">In stock (qty)</th>
                <th className="px-4 py-3 text-right">Out on last count</th>
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 4 }).map((_, i) => (
                <tr key={`sk-${i}`} className="border-b border-gray-100">
                  {Array.from({ length: COLS }).map((__, j) => <td key={j} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td>)}
                </tr>
              ))}
              {!loading && articles.map((a) => {
                const open = expanded.has(a.article_id);
                const stocked = a.floors.filter((f) => f.in_stock_packs > 0).length;
                return (
                  <Fragment key={a.article_id}>
                    <tr
                      className="group border-b border-gray-100 hover:bg-gray-50 cursor-pointer"
                      onClick={() => toggle(a.article_id)}
                      title={open ? 'Hide floors' : 'Show floors'}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-start gap-2">
                          {/* The row does the toggling -- this button only lets the keyboard reach it. */}
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-label={`${open ? 'Hide' : 'Show'} floors of ${articleText(a)}`}
                            className="mt-0.5 shrink-0 rounded text-gray-400 group-hover:text-[#003049] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c1121f]/30"
                          >
                            <ChevronDown size={16} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
                          </button>
                          <div>
                            <span className="block text-[#003049] font-medium">{articleText(a)}</span>
                            <span className="block text-xs text-gray-400">
                              {stocked ? `On ${stocked} floor${stocked !== 1 ? 's' : ''}` : 'None in stock'}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold">{fmt(a.in_stock_packs)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{withUnit(a.in_stock_pcs, a.unit_metric)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{outText(a.out_last_packs, a.out_last_pcs, a.unit_metric)}</td>
                    </tr>
                    {open && (
                      <tr className="border-b border-gray-100 bg-gray-50/60">
                        <td colSpan={COLS} className="px-4 py-3">
                          <table className="w-full max-w-2xl text-xs">
                            <thead>
                              <tr className="text-left text-gray-500 uppercase tracking-wide">
                                <th className="py-1.5 pr-2 font-semibold">Floor</th>
                                <th className="py-1.5 pr-2 font-semibold text-right">In stock (packs)</th>
                                <th className="py-1.5 pr-2 font-semibold text-right">In stock (qty)</th>
                                <th className="py-1.5 font-semibold text-right">Out on last count</th>
                              </tr>
                            </thead>
                            <tbody>
                              {a.floors.map((f) => (
                                <tr key={`${a.article_id}:${f.floor_id}`} className="border-t border-gray-100">
                                  <td className="py-1.5 pr-2 text-gray-700">{f.floor_name || '—'}</td>
                                  <td className="py-1.5 pr-2 text-right tabular-nums font-medium text-[#003049]">{fmt(f.in_stock_packs)}</td>
                                  <td className="py-1.5 pr-2 text-right tabular-nums">{withUnit(f.in_stock_pcs, f.unit_metric)}</td>
                                  <td className="py-1.5 text-right tabular-nums text-gray-500">{outText(f.out_last_packs, f.out_last_pcs, f.unit_metric)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {!loading && !articles.length && (
            <p className="text-center text-sm text-gray-500 py-10">No stickered stock yet.</p>
          )}
        </div>
      </section>
    </div>
  );
}

function Tile({ label, value, sub, warn }) {
  return (
    <div className={`bg-white rounded-xl border p-4 ${warn ? 'border-amber-300' : 'border-gray-200'}`}>
      <p className="text-xs font-medium text-gray-500">{label}</p>
      <p className={`text-xl font-bold tabular-nums ${warn ? 'text-amber-700' : 'text-[#003049]'}`}>{value}</p>
      <p className="text-xs text-gray-400">{sub}</p>
    </div>
  );
}
