import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, ChevronDown, Download } from 'lucide-react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { getStock } from '../../api/stock.api';
import { useSessionState } from '../../hooks/useSessionState';
import { useRBAC } from '../../hooks/useRBAC';
import { PAGE } from '../../utils/permissions';
import { formatDate } from '../../utils/formatters';
import { rateLabel, rupees } from '../../utils/stockRates';
import { SECTIONS, STATUS_BADGE, STOCK_STATUS } from '../../utils/stockStatus';
import {
  articlesOf, downloadRows, dozensOf, findRows, fmt, packsText, qty, toastMessage, totalsOf, warehouseKey,
} from './stockHelpers';

// IN STOCK: one row per article; click it for its floors, what went out on the
// last count, and the open POs that need it.
//
// Today is live: the last finished count plus today's scans. A past count day
// is the stock held that day -- a pack missed that day but found later counts,
// so a past day can still rise.
//
// Need, After and Status show for today across all warehouses only: open POs
// belong to no past day and no one warehouse. Recipes name raw material by raw
// product, so then an article shows under the raw product it counts as (linked
// on Purchase Config -> Stock Setup).
//
// Value is today's price, not the cost: the rate in force on the day (Stock
// Rates) x the quantity. Admin/Owner only -- the server sends `sees` with what
// this person may have, and never the rest.

const STOCK_SETUP_PATH = '/admin/purchase-config?tab=stockSetup';
const NO_WAREHOUSE = 'No warehouse';
const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30';
const numCls = 'px-2 sm:px-4 py-3 text-right tabular-nums whitespace-nowrap';
const noteCls = 'flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800';

const rowKey = (r) => `${r.kind}:${r.id}`;
const sectionLabel = (key) => SECTIONS.find((s) => s.key === key)?.label;

// The table on screen, numbers as numbers. Never a sticker key.
const exportColumns = (need, value) => [
  { header: 'Section', get: (r) => sectionLabel(r.section), wch: 14 },
  { header: 'Article', key: 'label', wch: 40 },
  { header: 'Packs', key: 'packs', wch: 8 },
  { header: 'Quantity', key: 'qty', wch: 10 },
  { header: 'Unit', key: 'unit', wch: 8 },
  ...(need ? [
    { header: 'Needed by open POs', key: 'need', wch: 20 },
    { header: 'After open POs', key: 'after', wch: 16 },
    { header: 'Minimum', key: 'min_stock', wch: 10 },
    { header: 'Status', key: 'status', wch: 16 },
  ] : []),
  ...(value ? [{ header: 'Value (₹)', key: 'value', wch: 14 }] : []),
];

export default function InStockTab() {
  const canOpenSetup = useRBAC().can(PAGE.PURCHASE_CONFIG);
  const [date, setDate] = useState(''); // '' = today, live
  const [answer, setAnswer] = useState({ date: null, data: null, failed: false });
  const [warehouse, setWarehouse] = useState('');
  const [section, setSection] = useSessionState('stock.section', '');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(() => new Set());

  useEffect(() => {
    let current = true; // a slower answer for a day no longer picked is dropped
    getStock({ date: date || undefined })
      .then((data) => { if (current) setAnswer({ date, data, failed: false }); })
      .catch((err) => {
        if (!current) return;
        // What was loaded stays, so another day can be picked; its rows don't.
        setAnswer((a) => ({ date, data: a.data && { ...a.data, rows: [] }, failed: true }));
        toast.error(toastMessage(err, 'Could not load stock'));
      });
    return () => { current = false; };
  }, [date]);

  const { data, failed } = answer;
  const loading = answer.date !== date;
  const ready = !loading && !failed;
  const found = useMemo(() => findRows(data?.rows || [], { warehouse, search }), [data, warehouse, search]);
  const rows = section ? found.filter((r) => r.section === section) : found;
  const need = !!data?.sees.need && !warehouse;
  const value = !!data?.sees.value;
  const totals = totalsOf(rows);
  const cols = 3 + (need ? 3 : 0) + (value ? 1 : 0);

  const toggle = (r) => setExpanded((prev) => {
    const next = new Set(prev);
    if (!next.delete(rowKey(r))) next.add(rowKey(r));
    return next;
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        {data?.sees.past && (
          <label className="block flex-1 min-w-[9rem] sm:flex-none sm:w-44">
            <span className="block text-xs font-medium text-gray-600 mb-1">Day</span>
            <select value={date} onChange={(e) => setDate(e.target.value)} className={inputCls}>
              <option value="">Today (live)</option>
              {data.days.map((d) => <option key={d} value={d}>{formatDate(d)}</option>)}
            </select>
          </label>
        )}
        <label className="block flex-1 min-w-[9rem] sm:flex-none sm:w-44">
          <span className="block text-xs font-medium text-gray-600 mb-1">Warehouse</span>
          <select value={warehouse} onChange={(e) => setWarehouse(e.target.value)} className={inputCls}>
            <option value="">All warehouses</option>
            {(data?.warehouses || []).map((w) => (
              <option key={warehouseKey(w.warehouse_id)} value={warehouseKey(w.warehouse_id)}>{w.warehouse_name || NO_WAREHOUSE}</option>
            ))}
          </select>
        </label>
        <label className="block w-full sm:w-64">
          <span className="block text-xs font-medium text-gray-600 mb-1">Search</span>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Article" className={inputCls} />
        </label>
        <Button
          variant="outline"
          className="sm:ml-auto"
          disabled={loading || !rows.length}
          onClick={() => downloadRows(`stock-${data.date}`, exportColumns(need, value), rows)}
        >
          <Download size={16} />Download
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {[{ key: '', label: 'All' }, ...SECTIONS].map((s) => {
          const list = s.key ? found.filter((r) => r.section === s.key) : found;
          const short = need ? list.filter((r) => r.status === STOCK_STATUS.SHORT).length : 0;
          const active = s.key === section;
          return (
            <button
              key={s.key || 'all'}
              type="button"
              aria-pressed={active}
              onClick={() => setSection(s.key)}
              className={`px-3 py-1.5 rounded-full border text-sm font-medium flex items-center gap-2 transition-colors ${
                active ? 'bg-[#003049] text-white border-[#003049]' : 'bg-white text-gray-600 border-gray-200 hover:border-[#003049]'
              }`}
            >
              {s.label}
              <span className={`text-xs ${active ? 'text-white/70' : 'text-gray-500'}`}>{ready ? list.length : '…'}</span>
              {ready && short > 0 && <Badge color="red">{short} short</Badge>}
            </button>
          );
        })}
      </div>

      {need && ready && <Notes data={data} unlinked={!section || section === 'raw' ? data.unlinked_count : 0} canOpenSetup={canOpenSetup} />}

      <section className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 p-4 border-b border-gray-100 min-h-[3.5rem]">
          {ready && (
            <>
              <p className="text-sm text-[#003049]">
                <span className="font-semibold">{packsText(totals.packs)}</span>
                {value && <> · <span className="font-semibold">{rupees(totals.value)}</span></>}
                {value && totals.unpriced > 0 && (
                  <span className="text-amber-700">
                    {' '}· {fmt(totals.unpriced)} article{totals.unpriced !== 1 ? 's' : ''} without a rate, not in the value.{' '}
                    <Link to="/stock/rates" className="text-[#c1121f] font-medium hover:underline">Set rates</Link>
                  </span>
                )}
              </p>
              <p className="text-xs text-gray-500">{whenText(data)}</p>
            </>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3">Article</th>
                <th className="px-2 sm:px-4 py-3 text-right">Packs</th>
                <th className="px-2 sm:px-4 py-3 text-right">Qty</th>
                {need && (
                  <>
                    <th className="px-2 sm:px-4 py-3 text-right" title="What open marketplace POs still need">Need</th>
                    <th className="px-2 sm:px-4 py-3 text-right" title="What is left after open POs">After</th>
                    <th className="px-2 sm:px-4 py-3">Status</th>
                  </>
                )}
                {value && <th className="px-2 sm:px-4 py-3 text-right">Value</th>}
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 6 }).map((_, i) => (
                <tr key={`sk-${i}`} className="border-b border-gray-100">
                  {Array.from({ length: cols }).map((__, j) => <td key={j} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td>)}
                </tr>
              ))}
              {!loading && rows.map((r) => {
                const open = expanded.has(rowKey(r));
                return (
                  <Fragment key={rowKey(r)}>
                    <tr className="group border-b border-gray-100 hover:bg-gray-50 cursor-pointer" onClick={() => toggle(r)}>
                      <td className="pl-4 pr-2 sm:pr-4 py-3 min-w-[11rem]">
                        <div className="flex items-start gap-2">
                          {/* The row does the toggling -- this button only lets the keyboard reach it. */}
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-label={`${open ? 'Hide' : 'Show'} floors of ${r.label}`}
                            className="mt-0.5 shrink-0 rounded text-gray-400 group-hover:text-[#003049] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c1121f]/30"
                          >
                            <ChevronDown size={16} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
                          </button>
                          <span className="text-[#003049] font-medium">{r.label}</span>
                        </div>
                      </td>
                      <td className={`${numCls} font-semibold`}>{fmt(r.packs)}</td>
                      <td className={numCls}><Amount n={r.qty} row={r} /></td>
                      {need && (
                        <>
                          <td className={numCls}>{r.need ? <Amount n={r.need} row={r} /> : <Dash />}</td>
                          <td className={`${numCls} font-semibold ${r.after < 0 ? 'text-red-700' : 'text-[#003049]'}`}>
                            {r.after == null ? <Dash /> : <Amount n={r.after} row={r} />}
                          </td>
                          <td className="px-2 sm:px-4 py-3 whitespace-nowrap"><Badge color={STATUS_BADGE[r.status]}>{r.status}</Badge></td>
                        </>
                      )}
                      {value && (
                        <td className={`${numCls} font-semibold`}>
                          {r.value != null ? rupees(r.value) : r.packs > 0 ? <Badge color="orange">No rate</Badge> : <Dash />}
                        </td>
                      )}
                    </tr>
                    {open && (
                      <tr className="border-b border-gray-100 bg-gray-50/60">
                        <td colSpan={cols} className="px-4 py-3">
                          {/* On a phone the table scrolls sideways; this stays in view. */}
                          <div className="sticky left-4 w-[calc(100vw-5rem)] sm:static sm:w-auto">
                            <RowDetail row={r} live={data.live} need={need} value={value} />
                          </div>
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
              {failed ? 'Could not load stock. Reload the page to try again.'
                : data.rows.length ? 'Nothing matches the filters.' : 'No stock. A pack counts from its first scan.'}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

function whenText(data) {
  if (!data.live) return `Held on ${formatDate(data.date)}. Packs missed that day but found later are included.`;
  const last = data.last_count ? `Last full count ${formatDate(data.last_count)}` : 'No full count yet';
  return `${last} · ${packsText(data.scanned_today)} scanned today`;
}

function Dash() {
  return <span className="text-gray-400">—</span>;
}

// Raw products count pieces, so their dozens are shown too.
function Amount({ n, row }) {
  return (
    <>
      {qty(n, row.unit)}
      {row.kind === 'raw' && !!n && <span className="block text-xs font-normal text-gray-500">{fmt(dozensOf(n))} dz</span>}
    </>
  );
}

// What the Need column could not work out, and where to fix it.
function Notes({ data, unlinked, canOpenSetup }) {
  const unmapped = data.unmapped_line_count;
  return (
    <>
      {unlinked > 0 && (
        <div className={noteCls}>
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <p>
            <span className="font-medium">{unlinked} raw material article{unlinked !== 1 ? 's' : ''} not linked.</span>{' '}
            Open POs can&apos;t be checked against {unlinked !== 1 ? 'them' : 'it'} until someone picks the raw product under Purchase Config → Stock Setup.{' '}
            {canOpenSetup && <Link to={STOCK_SETUP_PATH} className="font-medium text-[#c1121f] hover:underline">Open Stock Setup</Link>}
          </p>
        </div>
      )}
      {unmapped > 0 && (
        <div className={noteCls}>
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <details className="min-w-0 flex-1">
            <summary className="cursor-pointer">
              <span className="font-medium">{unmapped} open PO line{unmapped !== 1 ? 's' : ''} not matched to a SKU</span>, so not in Need. Add the item code under SKU Products.
            </summary>
            <div className="mt-2 overflow-x-auto rounded-lg border border-amber-200 bg-white">
              <table className="w-full text-xs text-gray-700">
                <thead>
                  <tr className="bg-amber-100/60 text-left text-amber-900">
                    {['PO', 'Vendor', 'Item code', 'Description'].map((h) => <th key={h} className="px-2 py-1.5 font-semibold">{h}</th>)}
                    <th className="px-2 py-1.5 font-semibold text-right">Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {data.unmapped_samples.map((s, i) => (
                    <tr key={i} className="border-t border-amber-100">
                      <td className="px-2 py-1.5"><PoLink id={s.po_id} /></td>
                      <td className="px-2 py-1.5">{s.vendor}</td>
                      <td className="px-2 py-1.5 font-mono">{s.item_code}</td>
                      <td className="px-2 py-1.5">{s.item_desc || '—'}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{fmt(s.qty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {unmapped > data.unmapped_samples.length && <p className="mt-1 text-xs">Showing the first {data.unmapped_samples.length}.</p>}
          </details>
        </div>
      )}
    </>
  );
}

function PoLink({ id }) {
  return <Link to={`/purchase-orders/${id}`} className="font-mono font-semibold text-[#c1121f] hover:underline">{id}</Link>;
}

const headCls = 'text-xs font-semibold text-gray-600 uppercase tracking-wide mb-1';

function RowDetail({ row, live, need, value }) {
  const articles = articlesOf(row);
  return (
    <div className={`grid gap-4 ${need ? 'md:grid-cols-2' : ''}`}>
      <div className="space-y-3 min-w-0 max-w-2xl">
        {!articles.length && <p className="text-xs text-gray-600">No article is linked to {row.label} yet.</p>}
        {articles.map((a) => (
          <div key={a.id}>
            <p className={row.kind === 'raw' ? 'text-xs font-medium text-[#003049] mb-1' : headCls}>{row.kind === 'raw' ? a.label : 'Floors'}</p>
            <Floors article={a} live={live} value={value} />
            {value && a.rate != null && <p className="mt-1 text-xs text-gray-500">Rate {rateLabel(a.rate, a.unit)}, set {formatDate(a.rate_date)}</p>}
          </div>
        ))}
      </div>
      {need && (
        <div className="min-w-0">
          <p className={headCls}>Open POs needing it</p>
          {row.pos.length ? (
            <table className="w-full text-xs">
              <tbody>
                {row.pos.map((p) => (
                  <tr key={p.po_id} className="border-t border-gray-100">
                    <td className="py-1.5 pr-2"><PoLink id={p.po_id} /></td>
                    <td className="py-1.5 pr-2 text-gray-600">{p.vendor}</td>
                    <td className="py-1.5 pr-2 text-gray-500 whitespace-nowrap">{formatDate(p.po_date)}</td>
                    <td className="py-1.5 text-right tabular-nums font-medium text-[#003049]">{qty(p.qty, row.unit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="text-xs text-gray-500">None.</p>}
          {row.min_stock != null && <p className="mt-2 text-xs text-gray-600">Minimum to keep: {qty(row.min_stock, row.unit)}</p>}
        </div>
      )}
    </div>
  );
}

function Floors({ article, live, value }) {
  if (!article.floors.length) return <p className="text-xs text-gray-500">None in stock.</p>;
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-left text-gray-600">
          <th className="py-1 pr-2 font-medium">Floor</th>
          <th className="py-1 pr-2 font-medium text-right">Packs</th>
          <th className="py-1 pr-2 font-medium text-right">Qty</th>
          {live && <th className="py-1 pr-2 font-medium text-right">Out last count</th>}
          {value && <th className="py-1 font-medium text-right">Value</th>}
        </tr>
      </thead>
      <tbody>
        {article.floors.map((f) => (
          <tr key={f.floor_id} className="border-t border-gray-100">
            <td className="py-1.5 pr-2 text-gray-700">{f.floor_name}</td>
            <td className="py-1.5 pr-2 text-right tabular-nums font-medium text-[#003049]">{fmt(f.packs)}</td>
            <td className="py-1.5 pr-2 text-right tabular-nums">{qty(f.qty, article.unit)}</td>
            {live && <td className="py-1.5 pr-2 text-right tabular-nums text-gray-500">{f.out_packs ? `${fmt(f.out_packs)} (${qty(f.out_qty, article.unit)})` : '—'}</td>}
            {value && <td className="py-1.5 text-right tabular-nums">{rupees(f.value)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
