import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { Download } from 'lucide-react';
import Button from '../../components/ui/Button';
import Badge from '../../components/ui/Badge';
import { getStockValue } from '../../api/stock.api';
import { formatDate } from '../../utils/formatters';
import { rateLabel, rupees } from '../../utils/stockRates';
import { articleText, fmt, toastMessage } from './stockHelpers';

// Stock per warehouse, and per article within it (109, client 2026-12-16) --
// the Stock Value page (PAGE.STOCK_VALUE, 2026-12-20).
//
// RUPEES ARE ADMIN/OWNER ONLY. Anyone else given the page sees Warehouse,
// Article, Packs and Quantity: no cards, no Rate / Rate date / Value columns,
// none in the XLSX -- and the server never sends them (`priced: false`), so
// hiding them here is a courtesy, not the check.
//
// Value = today's price, not the cost: the Stock Rates page's rate in force on
// the day (rupees per the article's own unit) x the pieces in stock. "Today"
// is live -- the latest finished count plus today's scans, as Current stock.
// A past count day shows the packs HELD that day: a pack the scanner missed
// that day but saw before and after it counts, on the floor it turned up on
// next (client, 2026-12-20) -- so a past day rises when a missed pack turns
// up. A pack's warehouse is its floor's (Purchase Config -> Floors). A sticker
// never scanned is in no figure. An article with no rate is counted in packs
// but not in rupees -- the warning tile links to Stock Rates to fix it.

const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30';
const NO_WAREHOUSE = 'No warehouse';
const whKey = (id) => (id == null ? 'none' : String(id));

// Local copy of the house XLSX helper (frontend/CLAUDE.md: duplicated per page
// by design). Numbers stay numbers, so the sheet sums.
function downloadRows(filename, columns, rows) {
  const header = columns.map((c) => c.header);
  const data = rows.map((r) => columns.map((c) => {
    const v = c.get ? c.get(r) : r[c.key];
    return v == null ? '' : v;
  }));
  const ws = XLSX.utils.aoa_to_sheet([header, ...data]);
  ws['!cols'] = columns.map((c) => ({ wch: c.wch || 16 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Stock value');
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  XLSX.writeFile(wb, `${filename}-${stamp}.xlsx`);
}

const STOCK_COLUMNS = [
  { header: 'Warehouse', get: (r) => r.warehouse_name || NO_WAREHOUSE, wch: 18 },
  { header: 'Article', get: articleText, wch: 40 },
  { header: 'Packs', key: 'packs', wch: 8 },
  { header: 'Quantity', key: 'qty', wch: 10 },
  { header: 'Unit', key: 'unit_metric', wch: 8 },
];
// Admin/Owner only.
const RUPEE_COLUMNS = [
  { header: 'Rate (₹ per unit)', key: 'rate', wch: 16 },
  { header: 'Rate date', key: 'rate_date', wch: 12 },
  { header: 'Value (₹)', key: 'value', wch: 14 },
];

export default function StockValueTab({ isAdmin }) {
  const [date, setDate] = useState(''); // '' = today, live
  const [warehouse, setWarehouse] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const fetchValue = (d) => getStockValue({ date: d || undefined })
    .then(setData)
    .catch((err) => toast.error(toastMessage(err, 'Could not load the stock value')))
    .finally(() => setLoading(false));

  useEffect(() => { fetchValue(''); }, []);

  const pickDate = (d) => {
    setDate(d);
    setLoading(true);
    fetchValue(d);
  };

  const rows = useMemo(
    () => (data?.rows || []).filter((r) => !warehouse || whKey(r.warehouse_id) === warehouse),
    [data, warehouse],
  );
  const t = data?.totals;
  const days = data?.days || [];
  // The server decides (priced); isAdmin only keeps a stale response from
  // showing a card it no longer should.
  const priced = isAdmin && !!data?.priced && !!t;
  const cols = priced ? 7 : 4;
  const exportColumns = priced ? [...STOCK_COLUMNS, ...RUPEE_COLUMNS] : STOCK_COLUMNS;

  return (
    <div className="space-y-4">
      {priced && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Tile
            label={data.live ? 'Stock value today' : `Stock value on ${formatDate(data.date)}`}
            value={rupees(t.value)}
            sub={`${fmt(t.packs)} pack${t.packs !== 1 ? 's' : ''}${data.live ? ' · live' : ''}`}
            strong
          />
          {data.warehouses.map((w) => (
            <Tile
              key={whKey(w.warehouse_id)}
              label={w.warehouse_name || NO_WAREHOUSE}
              value={rupees(w.value)}
              sub={`${fmt(w.packs)} pack${w.packs !== 1 ? 's' : ''}${w.missing_rate_packs ? ` · ${fmt(w.missing_rate_packs)} not priced` : ''}`}
              warn={w.warehouse_id == null}
            />
          ))}
          {t.missing_rate_articles > 0 && (
            <div className="bg-white rounded-xl border border-amber-300 p-4">
              <p className="text-xs font-medium text-gray-500">Not priced</p>
              <p className="text-xl font-bold tabular-nums text-amber-700">
                {fmt(t.missing_rate_articles)} article{t.missing_rate_articles !== 1 ? 's' : ''}
              </p>
              <p className="text-xs text-gray-500">
                {fmt(t.missing_rate_packs)} pack{t.missing_rate_packs !== 1 ? 's' : ''} left out of the total ·{' '}
                <Link to="/stock/rates" className="text-[#c1121f] font-medium hover:underline">Set rates</Link>
              </p>
            </div>
          )}
        </div>
      )}

      <section className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap items-end justify-between gap-3 p-4 border-b border-gray-100">
          <div className="flex flex-wrap items-end gap-3">
            <label className="block w-52">
              <span className="block text-xs font-medium text-gray-600 mb-1">Day</span>
              <select value={date} onChange={(e) => pickDate(e.target.value)} className={inputCls}>
                <option value="">Today (live)</option>
                {days.map((d) => <option key={d} value={d}>{formatDate(d)}</option>)}
              </select>
            </label>
            <label className="block w-48">
              <span className="block text-xs font-medium text-gray-600 mb-1">Warehouse</span>
              <select value={warehouse} onChange={(e) => setWarehouse(e.target.value)} className={inputCls}>
                <option value="">All warehouses</option>
                {(data?.warehouses || []).map((w) => (
                  <option key={whKey(w.warehouse_id)} value={whKey(w.warehouse_id)}>{w.warehouse_name || NO_WAREHOUSE}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            {priced && (
              <p className="text-xs text-gray-500 max-w-sm">
                Today&apos;s price × the pieces in stock. Rates are set on{' '}
                <Link to="/stock/rates" className="text-[#c1121f] hover:underline">Stock Rates</Link>; a warehouse is a floor&apos;s, set in Purchase Config → Floors.
              </p>
            )}
            <Button
              variant="outline"
              disabled={!rows.length}
              onClick={() => downloadRows(`${priced ? 'stock-value' : 'stock'}-${data?.date || 'today'}`, exportColumns, rows)}
            >
              <Download size={16} /> Download XLSX
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3">Warehouse</th>
                <th className="px-4 py-3">Article</th>
                <th className="px-4 py-3 text-right">Packs</th>
                <th className="px-4 py-3 text-right">Quantity</th>
                {priced && (
                  <>
                    <th className="px-4 py-3 text-right">Rate</th>
                    <th className="px-4 py-3">Rate date</th>
                    <th className="px-4 py-3 text-right">Value</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 4 }).map((_, i) => (
                <tr key={`sk-${i}`} className="border-b border-gray-100">
                  {Array.from({ length: cols }).map((__, j) => <td key={j} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td>)}
                </tr>
              ))}
              {!loading && rows.map((r) => (
                <tr key={`${whKey(r.warehouse_id)}:${r.article_id}`} className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-3 whitespace-nowrap">
                    {r.warehouse_name || <span className="text-amber-700">{NO_WAREHOUSE}</span>}
                  </td>
                  <td className="px-4 py-3 text-[#003049] font-medium">{articleText(r)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmt(r.packs)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmt(r.qty)}{r.unit_metric ? ` ${r.unit_metric}` : ''}</td>
                  {priced && (
                    <>
                      <td className="px-4 py-3 text-right tabular-nums">{rateLabel(r.rate, r.unit_metric)}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-gray-500">{r.rate_date ? formatDate(r.rate_date) : '—'}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold">
                        {r.value == null ? <Badge color="orange">No rate</Badge> : rupees(r.value)}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && !rows.length && (
            <p className="text-center text-gray-400 py-8">
              {data?.rows?.length ? 'No stock in this warehouse.' : 'Nothing in stock on this day — stock counts from each sticker\'s first scan.'}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

function Tile({ label, value, sub, warn, strong }) {
  return (
    <div className={`rounded-xl border p-4 ${strong ? 'bg-[#003049] border-[#003049]' : 'bg-white'} ${warn ? 'border-amber-300' : strong ? '' : 'border-gray-200'}`}>
      <p className={`text-xs font-medium ${strong ? 'text-white/70' : 'text-gray-500'}`}>{label}</p>
      <p className={`text-xl font-bold tabular-nums ${strong ? 'text-white' : warn ? 'text-amber-700' : 'text-[#003049]'}`}>{value}</p>
      <p className={`text-xs ${strong ? 'text-white/60' : 'text-gray-400'}`}>{sub}</p>
    </div>
  );
}
