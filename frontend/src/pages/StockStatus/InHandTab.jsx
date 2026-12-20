import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, ChevronDown, ChevronRight, Download, Link2 } from 'lucide-react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { getInHand, updateMinimum } from '../../api/stockStatus.api';
import { useSessionState } from '../../hooks/useSessionState';
import { useRBAC } from '../../hooks/useRBAC';
import { PAGE } from '../../utils/permissions';
import { formatDate } from '../../utils/formatters';
import { SECTIONS, STATUS_BADGE, STOCK_STATUS, minStockError, stockStatusOf } from '../../utils/stockStatus';
import LinkArticlesModal from './LinkArticlesModal';
import { downloadRows, dozensOf, fmt, qty, toastMessage } from './stockStatusHelpers';

// IN HAND (migration 114): the stock held at the latest FINISHED count (T-1),
// against what Open marketplace POs still need (PO line -> vendor code -> SKU
// -> recipe), and what is left after them. One row per raw product (its stock
// = the articles linked to it, dozens x 12 = pieces), per Packaging and
// Barcode article, and per other article. Short (the POs need more than we
// hold), Below minimum, or OK -- the server works it out; the client recomputes
// it only after a minimum is saved, with the same rule (utils/stockStatus.js).

const COLS = 7;
const STATUS_FILTERS = ['', STOCK_STATUS.SHORT, STOCK_STATUS.BELOW_MIN, STOCK_STATUS.OK];

const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30';

const rowKey = (r) => `${r.kind}:${r.id}`;

const EXPORT_COLUMNS = (stockDate) => [
  { header: 'Section', get: (r) => SECTIONS.find((s) => s.key === r.section)?.label, wch: 14 },
  { header: 'Item', key: 'label', wch: 40 },
  { header: 'Category', get: (r) => (r.kind === 'raw' ? 'Raw product' : r.category), wch: 16 },
  { header: 'Unit', key: 'unit', wch: 8 },
  { header: `In stock (${stockDate || 'no count yet'})`, key: 'in_stock', wch: 22 },
  { header: 'Packs', key: 'packs', wch: 8 },
  { header: 'Needed by open POs', key: 'demand', wch: 20 },
  { header: 'After open POs', key: 'after', wch: 16 },
  { header: 'Minimum', key: 'min_stock', wch: 10 },
  { header: 'Status', key: 'status', wch: 16 },
];

export default function InHandTab() {
  const { canEditPage } = useRBAC();
  const canEditMin = canEditPage(PAGE.PROCUREMENT);
  const canLink = canEditPage(PAGE.PACKAGING);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useSessionState('stockStatus.section', 'raw');
  const [statusFilter, setStatusFilter] = useSessionState('stockStatus.status', '');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(() => new Set());
  const [linking, setLinking] = useState(false);

  const fetchData = () => getInHand()
    .then(setData)
    .catch((err) => toast.error(toastMessage(err, 'Could not load stock status')))
    .finally(() => setLoading(false));
  useEffect(() => { fetchData(); }, []);
  const reload = () => { setLoading(true); fetchData(); };

  const all = data?.rows || [];
  const inSection = all.filter((r) => r.section === section);
  const needle = search.trim().toLowerCase();
  const rows = inSection
    .filter((r) => !statusFilter || r.status === statusFilter)
    .filter((r) => !needle || `${r.label} ${r.category || ''}`.toLowerCase().includes(needle));
  const countOf = (list, status) => list.filter((r) => r.status === status).length;

  const toggle = (r) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(rowKey(r))) next.delete(rowKey(r)); else next.add(rowKey(r));
    return next;
  });

  // A saved minimum changes only that row's minimum and status.
  const onMinimumSaved = (r, min) => setData((d) => ({
    ...d,
    rows: d.rows.map((x) => (rowKey(x) === rowKey(r) ? { ...x, min_stock: min, status: stockStatusOf(x.after, min) } : x)),
  }));

  const exportRows = () => {
    if (!rows.length) { toast('Nothing to export'); return; }
    const label = SECTIONS.find((s) => s.key === section)?.label || section;
    downloadRows(`stock-status-${label.toLowerCase().replace(/\s+/g, '-')}`, EXPORT_COLUMNS(data?.stock_date), rows);
  };

  return (
    <div className="space-y-4">
      {/* Section chips, each with what needs attention in it. */}
      <div className="flex flex-wrap gap-2">
        {SECTIONS.map((s) => {
          const list = all.filter((r) => r.section === s.key);
          const short = countOf(list, STOCK_STATUS.SHORT);
          const low = countOf(list, STOCK_STATUS.BELOW_MIN);
          const active = s.key === section;
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => { setSection(s.key); setExpanded(new Set()); }}
              className={`px-3 py-1.5 rounded-full border text-sm font-medium flex items-center gap-2 transition-colors ${
                active ? 'bg-[#003049] text-white border-[#003049]' : 'bg-white text-gray-600 border-gray-200 hover:border-[#003049]'
              }`}
            >
              {s.label}
              <span className={`text-xs ${active ? 'text-white/70' : 'text-gray-400'}`}>{list.length}</span>
              {short > 0 && <Badge color="red">{short} short</Badge>}
              {low > 0 && <Badge color="orange">{low} low</Badge>}
            </button>
          );
        })}
      </div>

      {data && (
        <div className="grid grid-cols-3 gap-3">
          {[STOCK_STATUS.SHORT, STOCK_STATUS.BELOW_MIN, STOCK_STATUS.OK].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(statusFilter === st ? '' : st)}
              className={`text-left bg-white rounded-xl border p-4 transition-colors ${statusFilter === st ? 'border-[#c1121f] ring-2 ring-[#c1121f]/20' : 'border-gray-200 hover:border-gray-300'}`}
              title={statusFilter === st ? 'Show every status' : `Show only ${st}`}
            >
              <p className="text-xs font-medium text-gray-500">{st}</p>
              <p className={`text-xl font-bold tabular-nums ${st === STOCK_STATUS.SHORT ? 'text-red-700' : st === STOCK_STATUS.BELOW_MIN ? 'text-orange-700' : 'text-green-700'}`}>
                {countOf(inSection, st)}
              </p>
            </button>
          ))}
        </div>
      )}

      {section === 'raw' && data?.unlinked?.length > 0 && (
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <div className="flex items-start gap-2">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <span>
              <span className="font-medium">{data.unlinked.length} stickered Raw Material article{data.unlinked.length !== 1 ? 's' : ''}</span>{' '}
              {data.unlinked.length !== 1 ? "don't" : "doesn't"} count toward any raw product yet, so {data.unlinked.length !== 1 ? 'their' : 'its'} stock
              is not set against SKU demand here. {data.unlinked.length !== 1 ? 'They are' : 'It is'} listed under Others meanwhile.
            </span>
          </div>
          {canLink && (
            <Button size="sm" variant="secondary" onClick={() => setLinking(true)}>
              <Link2 size={14} />Link articles
            </Button>
          )}
        </div>
      )}

      {data?.unmapped_line_count > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <div>
            <span className="font-medium">{data.unmapped_line_count} open PO line{data.unmapped_line_count !== 1 ? 's' : ''}</span>{' '}
            couldn&apos;t be matched to a SKU and {data.unmapped_line_count !== 1 ? 'are' : 'is'} not counted below. Map the item code under SKU Products.
            <details className="mt-2">
              <summary className="cursor-pointer text-xs font-medium text-amber-800 hover:underline">Show details</summary>
              <div className="mt-2 overflow-x-auto rounded-lg border border-amber-200 bg-white">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-amber-100/60 text-amber-900">
                      <th className="px-2 py-1.5 text-left font-semibold">Vendor</th>
                      <th className="px-2 py-1.5 text-left font-semibold">Item Code/EAN</th>
                      <th className="px-2 py-1.5 text-left font-semibold">Description</th>
                      <th className="px-2 py-1.5 text-left font-semibold">PO ID</th>
                      <th className="px-2 py-1.5 text-right font-semibold">Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.unmapped_samples.map((s, i) => (
                      <tr key={i} className="border-t border-amber-100">
                        <td className="px-2 py-1.5 text-gray-700">{s.vendor}</td>
                        <td className="px-2 py-1.5 font-mono text-gray-800">{s.item_code}</td>
                        <td className="px-2 py-1.5 text-gray-600">{s.item_desc || '—'}</td>
                        <td className="px-2 py-1.5">
                          <Link to={`/purchase-orders/${s.po_id}`} className="font-mono font-semibold text-[#c1121f] hover:underline">{s.po_id}</Link>
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{fmt(s.qty)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {data.unmapped_samples.length >= 50 && <p className="mt-1 text-xs text-amber-700">Showing the first 50 unmatched lines.</p>}
            </details>
          </div>
        </div>
      )}

      <section className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap items-end justify-between gap-3 p-4 border-b border-gray-100">
          <p className="text-sm text-gray-600">
            {data?.stock_date
              ? <>Stock as of the <span className="font-medium text-[#003049]">{formatDate(data.stock_date)}</span> count · {fmt(data.open_po_count)} open PO{data.open_po_count !== 1 ? 's' : ''} counted.</>
              : data ? 'No count has finished yet — stock shows from the day after the first count.' : ' '}
            {data?.stock_date && <span className="ml-1 text-gray-500">Today&apos;s scans are not in it until tonight&apos;s count finishes.</span>}
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="block w-56">
              <span className="block text-xs font-medium text-gray-600 mb-1">Search</span>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Item or category" className={inputCls} />
            </label>
            <label className="block w-44">
              <span className="block text-xs font-medium text-gray-600 mb-1">Status</span>
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={inputCls}>
                {STATUS_FILTERS.map((s) => <option key={s || 'all'} value={s}>{s || 'Every status'}</option>)}
              </select>
            </label>
            <Button variant="outline" onClick={exportRows} disabled={loading}>
              <Download size={16} />Export
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3">Item</th>
                <th className="px-4 py-3 text-right">In stock</th>
                <th className="px-4 py-3 text-right">Needed by open POs</th>
                <th className="px-4 py-3 text-right">After open POs</th>
                <th className="px-4 py-3 w-40">Minimum</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-2 py-3 w-8" />
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 4 }).map((_, i) => (
                <tr key={`sk-${i}`} className="border-b border-gray-100">
                  {Array.from({ length: COLS }).map((__, j) => <td key={j} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td>)}
                </tr>
              ))}
              {!loading && rows.map((r) => {
                const open = expanded.has(rowKey(r));
                return (
                  <Fragment key={rowKey(r)}>
                    <tr className="border-b border-gray-100 hover:bg-gray-50">
                      <td className="px-4 py-3">
                        <button type="button" onClick={() => toggle(r)} className="text-left">
                          <span className="block text-[#003049] font-medium">{r.label}</span>
                          <span className="block text-xs text-gray-400">
                            {r.kind === 'raw'
                              ? (r.articles.length
                                ? `${r.articles.length} linked article${r.articles.length !== 1 ? 's' : ''} · ${fmt(r.packs)} pack${r.packs !== 1 ? 's' : ''}`
                                : <span className="text-amber-600">No articles linked yet</span>)
                              : `${r.category} · ${fmt(r.packs)} pack${r.packs !== 1 ? 's' : ''}`}
                          </span>
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                        {qty(r.in_stock, r.unit)}
                        {r.kind === 'raw' && r.in_stock > 0 && <span className="block text-xs text-gray-400">{fmt(dozensOf(r.in_stock))} dz</span>}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                        {r.demand ? qty(r.demand, r.unit) : <span className="text-gray-300">—</span>}
                        {r.pos.length > 0 && <span className="block text-xs text-gray-400">{r.pos.length} PO{r.pos.length !== 1 ? 's' : ''}</span>}
                      </td>
                      <td className={`px-4 py-3 text-right tabular-nums whitespace-nowrap font-semibold ${r.after < 0 ? 'text-red-700' : 'text-[#003049]'}`}>
                        {qty(r.after, r.unit)}
                        {r.kind === 'raw' && r.after !== 0 && <span className="block text-xs font-normal text-gray-400">{fmt(dozensOf(r.after))} dz</span>}
                      </td>
                      <td className="px-4 py-3">
                        <MinimumCell key={`${rowKey(r)}:${r.min_stock ?? ''}`} row={r} canEdit={canEditMin} onSaved={onMinimumSaved} />
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap"><Badge color={STATUS_BADGE[r.status]}>{r.status}</Badge></td>
                      <td className="px-2 py-3">
                        <button type="button" onClick={() => toggle(r)} className="text-gray-400 hover:text-[#003049]" title={open ? 'Hide details' : 'Show details'}>
                          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        </button>
                      </td>
                    </tr>
                    {open && (
                      <tr className="border-b border-gray-100 bg-gray-50/60">
                        <td colSpan={COLS} className="px-4 py-3">
                          <RowDetail row={r} stockDate={data?.stock_date} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {!loading && !rows.length && (
            <p className="text-center text-sm text-gray-500 py-10">
              {inSection.length ? 'Nothing matches the current filters.' : 'Nothing in this section yet.'}
            </p>
          )}
        </div>
      </section>

      <LinkArticlesModal
        isOpen={linking}
        onClose={() => setLinking(false)}
        unlinked={data?.unlinked || []}
        rawProducts={data?.raw_products || []}
        onSaved={() => { setLinking(false); reload(); }}
      />
    </div>
  );
}

// The minimum, typed in place and saved on Enter or on leaving the box. A
// raw product's is in pieces, an article's in its own unit. Keyed on the saved
// value by its row, so a save remounts it with the new one.
function MinimumCell({ row, canEdit, onSaved }) {
  const shown = row.min_stock == null ? '' : String(row.min_stock);
  const [draft, setDraft] = useState(shown);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  if (!canEdit) return <span className="tabular-nums">{row.min_stock == null ? <span className="text-gray-300">—</span> : qty(row.min_stock, row.unit)}</span>;

  const save = async () => {
    if (draft.trim() === shown) { setError(null); return; }
    const err = minStockError(draft);
    if (err) { setError(err); return; }
    setSaving(true);
    try {
      const res = await updateMinimum({ kind: row.kind, id: row.id, min_stock: draft.trim() });
      setError(null);
      onSaved(row, res.min_stock);
      toast.success(res.min_stock == null ? `Minimum cleared for ${row.label}` : `Minimum for ${row.label} set to ${qty(res.min_stock, row.unit)}`);
    } catch (e) {
      setError(toastMessage(e, 'Could not save the minimum'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="flex items-center gap-1">
        <input
          value={draft}
          onChange={(e) => { setDraft(e.target.value); setError(null); }}
          onBlur={save}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(shown); setError(null); } }}
          disabled={saving}
          inputMode="decimal"
          placeholder="None"
          className={`w-24 px-2 py-1 border rounded-lg text-sm text-right tabular-nums bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 ${error ? 'border-red-300' : 'border-gray-200'}`}
        />
        <span className="text-xs text-gray-400">{row.unit}</span>
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}

function RowDetail({ row, stockDate }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div>
        <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-1">
          {row.kind === 'raw' ? 'Linked articles' : 'Stock'}{stockDate ? ` · ${formatDate(stockDate)} count` : ''}
        </p>
        {row.kind === 'raw' ? (
          row.articles.length ? (
            <table className="w-full text-xs">
              <tbody>
                {row.articles.map((a) => (
                  <tr key={a.id} className="border-t border-gray-100">
                    <td className="py-1.5 pr-2 text-gray-700">{a.label}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums text-gray-500">{fmt(a.packs)} pack{a.packs !== 1 ? 's' : ''}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums text-gray-500">{qty(a.qty, a.unit_metric)}</td>
                    <td className="py-1.5 text-right tabular-nums font-medium text-[#003049]">{qty(a.pieces, 'pcs')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="text-xs text-gray-500">No article counts as {row.label} yet. Link one from the notice above, or under Packaging Items → Counts as.</p>
        ) : (
          <p className="text-xs text-gray-600">{fmt(row.packs)} pack{row.packs !== 1 ? 's' : ''} · {qty(row.in_stock, row.unit)}</p>
        )}
      </div>
      <div>
        <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-1">Open POs needing it</p>
        {row.pos.length ? (
          <table className="w-full text-xs">
            <tbody>
              {row.pos.map((p) => (
                <tr key={p.po_id} className="border-t border-gray-100">
                  <td className="py-1.5 pr-2">
                    <Link to={`/purchase-orders/${p.po_id}`} className="font-mono font-semibold text-[#c1121f] hover:underline">{p.po_id}</Link>
                  </td>
                  <td className="py-1.5 pr-2 text-gray-600">{p.vendor}</td>
                  <td className="py-1.5 pr-2 text-gray-500 whitespace-nowrap">{formatDate(p.po_date)}</td>
                  <td className="py-1.5 text-right tabular-nums font-medium text-[#003049]">{qty(p.qty, row.unit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="text-xs text-gray-500">No open PO needs it.</p>}
      </div>
    </div>
  );
}
