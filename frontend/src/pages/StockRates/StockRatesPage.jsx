import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { Download, History, Pencil, Search, Upload } from 'lucide-react';
import AppShell from '../../components/layout/AppShell';
import Button from '../../components/ui/Button';
import Badge from '../../components/ui/Badge';
import Modal from '../../components/ui/Modal';
import BulkUploadModal from '../products/BulkUploadModal';
import { listStockRates, getStockRateHistory, uploadStockRates, setStockRate } from '../../api/stockRates.api';
import { RATE_DECIMALS, rateError, rateLabel, rupees } from '../../utils/stockRates';
import { formatDate, formatDateTime } from '../../utils/formatters';

// The stock rate card (migration 109) -- ADMIN/OWNER ONLY (route, NAV and
// server alike).
//
// What each article is worth TODAY, in rupees per its own unit (per dozen, pc,
// kg) -- not what it cost (client, 2026-12-16). Upload a fresh sheet as often
// as daily: every upload is kept, dated, so the Stock value tab prices a past
// count day at that day's rates. A second upload on the same day replaces that
// day's rates. Download gives the upload's own columns with today's rates
// filled in, so the usual routine is download, change the rates, upload.

const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30';
const COLS = 6;

// The upload's columns -- also the download's, so a sheet round-trips.
const HEADERS = ['category', 'item_name', 'variant', 'unit_metric', 'rate'];

const articleText = (r) => `${r.category} · ${r.item_name}${r.variant ? ` · ${r.variant}` : ''}`;

function downloadRates(rows) {
  const data = rows.map((r) => [r.category, r.item_name, r.variant || '', r.unit_metric || '', r.rate ?? '']);
  const ws = XLSX.utils.aoa_to_sheet([HEADERS, ...data]);
  ws['!cols'] = [{ wch: 16 }, { wch: 32 }, { wch: 20 }, { wch: 12 }, { wch: 12 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Rates');
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  XLSX.writeFile(wb, `stock-rates-${stamp}.xlsx`);
}

export default function StockRatesPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [effectiveDate, setEffectiveDate] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [historyOf, setHistoryOf] = useState(null);

  // State is only set in the promise callbacks, so the mount effect can call
  // this directly. `load` adds the synchronous loading flag for later fetches.
  const fetchData = useCallback(() => listStockRates()
    .then((d) => {
      setData(d);
      setEffectiveDate((cur) => cur || d.today);
    })
    .catch((err) => toast.error(err.response?.data?.message || 'Could not load the rates'))
    .finally(() => setLoading(false)), []);
  const load = () => { setLoading(true); return fetchData(); };

  useEffect(() => { fetchData(); }, [fetchData]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.rows || []).filter((r) => (!onlyMissing || r.rate == null)
      && (!q || articleText(r).toLowerCase().includes(q)));
  }, [data, search, onlyMissing]);
  const missing = (data?.rows || []).filter((r) => r.rate == null && r.stickered).length;

  const uploadConfig = {
    title: `Upload stock rates — effective ${effectiveDate ? formatDate(effectiveDate) : 'today'}`,
    templateFileName: 'stock-rates-template.xlsx',
    headers: HEADERS,
    sampleRow: ['Raw Material', 'Socks', 'Navy', 'doz', '250'],
    requiredKeys: ['category', 'item_name'],
    instructions: `Rate = rupees per the article's own unit (per dozen, per pc, per kg), up to ${RATE_DECIMALS} decimals. Category + Item + Variant must match the catalog (case does not matter). Leave Unit blank, or it must match the catalog's — a per-pc rate for an article kept in dozens is refused. A blank rate is skipped, never cleared. Easiest: Download on the page, change the rates, upload it back.`,
    submit: (sheetRows) => uploadStockRates(sheetRows, effectiveDate),
    summarise: ({ inserted, updated, skipped, effective_date }) => {
      const parts = [];
      if (inserted) parts.push(`${inserted} rate${inserted !== 1 ? 's' : ''} added`);
      if (updated) parts.push(`${updated} replaced`);
      let msg = parts.length ? `${parts.join(', ')} for ${formatDate(effective_date)}.` : 'No rates saved.';
      if (skipped.length) msg += ` ${skipped.length} row${skipped.length !== 1 ? 's' : ''} skipped.`;
      return msg;
    },
  };

  return (
    <AppShell>
      <div className="mb-4">
        <h1 className="text-2xl font-bold text-[#003049]">Stock Rates</h1>
        <p className="text-gray-500 text-sm">
          Today&apos;s price of each article, per its own unit — what the Stock page values stock at. Every upload is kept, dated.
        </p>
      </div>

      <section className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap items-end justify-between gap-3 p-4 border-b border-gray-100">
          <div className="flex flex-wrap items-end gap-3">
            <label className="block w-64">
              <span className="block text-xs font-medium text-gray-600 mb-1">Article</span>
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} className={`${inputCls} pl-8`} placeholder="Search" />
              </div>
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700 pb-2 cursor-pointer">
              <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
              Only articles with no rate
              {missing > 0 && <Badge color="orange">{missing} stocked</Badge>}
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <Button variant="outline" onClick={() => downloadRates(data?.rows || [])} disabled={!data?.rows?.length}>
              <Download size={16} /> Download XLSX
            </Button>
            <label className="block w-44">
              <span className="block text-xs font-medium text-gray-600 mb-1">Rates effective on</span>
              <input
                type="date"
                value={effectiveDate}
                max={data?.today}
                onChange={(e) => setEffectiveDate(e.target.value)}
                className={inputCls}
              />
            </label>
            <Button onClick={() => setUploadOpen(true)} disabled={!effectiveDate}>
              <Upload size={16} /> Upload XLSX
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3">Article</th>
                <th className="px-4 py-3">Unit</th>
                <th className="px-4 py-3 text-right">Current rate</th>
                <th className="px-4 py-3">Effective from</th>
                <th className="px-4 py-3">Set by</th>
                <th className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 4 }).map((_, i) => (
                <tr key={`sk-${i}`} className="border-b border-gray-100">
                  {Array.from({ length: COLS }).map((__, j) => <td key={j} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td>)}
                </tr>
              ))}
              {!loading && rows.map((r) => (
                <tr key={r.article_id} className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-3 text-[#003049] font-medium">
                    {articleText(r)}
                    {!r.stickered && <span className="ml-2 text-xs text-gray-400">(no stickers)</span>}
                  </td>
                  <td className="px-4 py-3 text-gray-600">{r.unit_metric || '—'}</td>
                  <td className="px-4 py-3 text-right tabular-nums font-semibold">
                    {r.rate == null ? <Badge color="orange">No rate</Badge> : rateLabel(r.rate, r.unit_metric)}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{r.effective_date ? formatDate(r.effective_date) : '—'}</td>
                  <td className="px-4 py-3">
                    <div className="text-gray-600">{r.rate_set_by || '—'}</div>
                    {r.rate_set_at && <div className="text-[11px] text-gray-400">{formatDateTime(r.rate_set_at)}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <button type="button" onClick={() => setEditing(r)} title="Set rate" className="p-1.5 rounded hover:bg-gray-100 text-gray-500">
                        <Pencil size={14} />
                      </button>
                      <button type="button" onClick={() => setHistoryOf(r)} title="Rate history" className="p-1.5 rounded hover:bg-gray-100 text-gray-500">
                        <History size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && !rows.length && (
            <p className="text-center text-gray-400 py-8">
              {data?.rows?.length ? 'No articles match the current filters.' : 'No articles yet — rates are set for articles that have Barcode Station stickers.'}
            </p>
          )}
        </div>
      </section>

      <BulkUploadModal isOpen={uploadOpen} onClose={() => setUploadOpen(false)} onDone={load} config={uploadConfig} />
      {editing && (
        <RateModal
          row={editing}
          today={data?.today}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }}
        />
      )}
      {historyOf && <HistoryModal row={historyOf} onClose={() => setHistoryOf(null)} />}
    </AppShell>
  );
}

function RateModal({ row, today, onClose, onSaved }) {
  const [rate, setRate] = useState(row.rate == null ? '' : String(row.rate));
  const [date, setDate] = useState(today || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    const err = rateError(rate);
    if (err) { setError(err); return; }
    setSaving(true);
    try {
      await setStockRate(row.article_id, rate.trim(), date);
      toast.success(`Rate set for ${articleText(row)}`);
      onSaved();
    } catch (ex) {
      const message = ex.response?.data?.message || 'Save failed';
      if (ex.response?.status === 400) setError(message);
      else toast.error(message);
      setSaving(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title="Set rate">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm font-medium text-[#003049]">{articleText(row)}</p>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="block text-xs font-medium text-gray-600 mb-1">Rate (₹ per {row.unit_metric || 'unit'}) *</span>
            <input value={rate} onChange={(e) => { setRate(e.target.value); setError(''); }} className={inputCls} inputMode="decimal" autoFocus />
          </label>
          <label className="block">
            <span className="block text-xs font-medium text-gray-600 mb-1">Effective from</span>
            <input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className={inputCls} />
          </label>
        </div>
        <p className="text-xs text-gray-500">
          Current: {rateLabel(row.rate, row.unit_metric)}{row.effective_date ? ` since ${formatDate(row.effective_date)}` : ''}. A rate set for a day that
          already has one replaces it; other days keep theirs.
        </p>
        {error && <p className="text-sm text-[#c1121f]">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" loading={saving}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function HistoryModal({ row, onClose }) {
  const [hist, setHist] = useState(null);
  useEffect(() => {
    let cancelled = false;
    getStockRateHistory(row.article_id)
      .then((d) => { if (!cancelled) setHist(d.rows); })
      .catch((err) => {
        if (cancelled) return;
        toast.error(err.response?.data?.message || 'Could not load the history');
        setHist([]);
      });
    return () => { cancelled = true; };
  }, [row.article_id]);

  return (
    <Modal isOpen onClose={onClose} title={`Rates · ${articleText(row)}`}>
      {hist == null ? (
        <p className="text-sm text-gray-500 py-4 text-center">Loading…</p>
      ) : hist.length === 0 ? (
        <p className="text-sm text-gray-500 py-4 text-center">No rate has been set yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">
            <tr>
              <th className="px-3 py-2">Effective from</th>
              <th className="px-3 py-2 text-right">Rate</th>
              <th className="px-3 py-2">Set by</th>
            </tr>
          </thead>
          <tbody>
            {hist.map((h) => (
              <tr key={h.effective_date} className="border-b border-gray-100">
                <td className="px-3 py-2 whitespace-nowrap">{formatDate(h.effective_date)}</td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold">{rupees(h.rate)} / {row.unit_metric}</td>
                <td className="px-3 py-2">
                  <div className="text-gray-600">{h.set_by || '—'}</div>
                  <div className="text-[11px] text-gray-400">{formatDateTime(h.set_at)}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}
