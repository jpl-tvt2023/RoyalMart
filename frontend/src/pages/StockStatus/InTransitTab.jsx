import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Download } from 'lucide-react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { getInTransit } from '../../api/stockStatus.api';
import { formatDate } from '../../utils/formatters';
import { downloadRows, fmt, orderNo, qty, toastMessage } from './stockStatusHelpers';

// IN TRANSIT (migration 114): goods on their way, never added into In Hand.
//   In Stitching  lots still at Processing, Stitching or Packing with a balance
//                 to send on (Pending / Partial), per article, stage and the
//                 party holding them -- metres at Processing, dozens after.
//                 Goods that reached a warehouse are stock (and stickered), and
//                 Third Party goods are sold, so neither is here.
//   On order      outbound PO lines not yet fully received, in the line's unit.

const STAGE_ORDER = ['Processing', 'Stitching', 'Packing'];
const unitText = (u) => (u === 'dz' ? 'dz' : 'm');
const article = (r) => (r.variant ? `${r.item_name} · ${r.variant}` : r.item_name);

const STITCHING_COLUMNS = [
  { header: 'Category', key: 'category', wch: 16 },
  { header: 'Article', get: article, wch: 36 },
  { header: 'Stage', key: 'stage', wch: 12 },
  { header: 'Held by', key: 'stage_party_name', wch: 24 },
  { header: 'Balance', key: 'balance', wch: 10 },
  { header: 'Unit', get: (r) => unitText(r.balance_unit), wch: 6 },
  { header: 'Lots', key: 'lots', wch: 6 },
  { header: 'Oldest since', get: (r) => (r.oldest ? String(r.oldest).slice(0, 10) : ''), wch: 12 },
];

const ON_ORDER_COLUMNS = [
  { header: 'Category', key: 'category', wch: 16 },
  { header: 'Article', get: article, wch: 36 },
  { header: 'Vendor', key: 'vendor_name', wch: 24 },
  { header: 'PO', get: (r) => orderNo(r.po_id), wch: 8 },
  { header: 'PO date', key: 'po_date', wch: 12 },
  { header: 'Ordered', key: 'ordered', wch: 10 },
  { header: 'Received', key: 'received', wch: 10 },
  { header: 'Short', key: 'short', wch: 8 },
  { header: 'Pending', key: 'pending', wch: 10 },
  { header: 'Unit', key: 'unit_metric', wch: 8 },
  { header: 'Approved', get: (r) => (r.approved ? 'Yes' : 'No'), wch: 9 },
];

export default function InTransitTab() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    getInTransit()
      .then(setData)
      .catch((err) => toast.error(toastMessage(err, 'Could not load what is in transit')))
      .finally(() => setLoading(false));
  }, []);

  const needle = search.trim().toLowerCase();
  const matches = (r, extra = '') => !needle || `${r.category} ${article(r)} ${extra}`.toLowerCase().includes(needle);
  const stitching = (data?.stitching || []).filter((r) => matches(r, r.stage_party_name || ''));
  const onOrder = (data?.on_order || []).filter((r) => matches(r, r.vendor_name));

  // One total per stage, in its own unit.
  const stageTotals = STAGE_ORDER.map((stage) => {
    const list = stitching.filter((r) => r.stage === stage);
    return {
      stage,
      unit: stage === 'Processing' ? 'm' : 'dz',
      balance: Math.round(list.reduce((s, r) => s + r.balance, 0) * 100) / 100,
      lots: list.reduce((s, r) => s + r.lots, 0),
    };
  });

  const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid grid-cols-3 gap-3 flex-1 min-w-[18rem]">
          {stageTotals.map((t) => (
            <div key={t.stage} className="bg-white rounded-xl border border-gray-200 p-4">
              <p className="text-xs font-medium text-gray-500">At {t.stage}</p>
              <p className="text-xl font-bold tabular-nums text-[#003049]">{loading ? '…' : qty(t.balance, t.unit)}</p>
              <p className="text-xs text-gray-400">{fmt(t.lots)} lot{t.lots !== 1 ? 's' : ''}</p>
            </div>
          ))}
        </div>
        <label className="block w-64">
          <span className="block text-xs font-medium text-gray-600 mb-1">Search</span>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Article, party or vendor" className={inputCls} />
        </label>
      </div>

      <section className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-gray-100">
          <div>
            <h2 className="text-base font-semibold text-[#003049]">In Stitching</h2>
            <p className="text-xs text-gray-500">Lots still to be sent on — <Link to="/outbound/stitching" className="text-[#c1121f] hover:underline">open the Stitching page</Link></p>
          </div>
          <Button variant="outline" disabled={loading} onClick={() => (stitching.length ? downloadRows('in-stitching', STITCHING_COLUMNS, stitching) : toast('Nothing to export'))}>
            <Download size={16} />Export
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3">Article</th>
                <th className="px-4 py-3">Stage</th>
                <th className="px-4 py-3">Held by</th>
                <th className="px-4 py-3 text-right">Balance</th>
                <th className="px-4 py-3 text-right">Lots</th>
                <th className="px-4 py-3">Oldest since</th>
              </tr>
            </thead>
            <tbody>
              {loading && <SkeletonRows cols={6} />}
              {!loading && stitching.map((r, i) => (
                <tr key={`${r.category}|${article(r)}|${r.stage}|${r.stage_party_name || ''}|${i}`} className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <span className="block text-[#003049] font-medium">{article(r)}</span>
                    <span className="block text-xs text-gray-400">{r.category}</span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{r.stage}</td>
                  <td className="px-4 py-3">{r.stage_party_name || <span className="text-gray-300">—</span>}</td>
                  <td className="px-4 py-3 text-right tabular-nums font-semibold">{qty(r.balance, unitText(r.balance_unit))}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{fmt(r.lots)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatDate(r.oldest)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && !stitching.length && (
            <p className="text-center text-sm text-gray-500 py-10">{needle ? 'Nothing matches the search.' : 'Nothing is waiting at Processing, Stitching or Packing.'}</p>
          )}
        </div>
      </section>

      <section className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-gray-100">
          <div>
            <h2 className="text-base font-semibold text-[#003049]">On order from suppliers</h2>
            <p className="text-xs text-gray-500">Outbound PO lines not yet fully received</p>
          </div>
          <Button variant="outline" disabled={loading} onClick={() => (onOrder.length ? downloadRows('on-order', ON_ORDER_COLUMNS, onOrder) : toast('Nothing to export'))}>
            <Download size={16} />Export
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-gray-50 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3">Article</th>
                <th className="px-4 py-3">Vendor</th>
                <th className="px-4 py-3">PO</th>
                <th className="px-4 py-3">PO date</th>
                <th className="px-4 py-3 text-right">Ordered</th>
                <th className="px-4 py-3 text-right">Received</th>
                <th className="px-4 py-3 text-right">Pending</th>
              </tr>
            </thead>
            <tbody>
              {loading && <SkeletonRows cols={7} />}
              {!loading && onOrder.map((r) => (
                <tr key={r.line_id} className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <span className="block text-[#003049] font-medium">{article(r)}</span>
                    <span className="block text-xs text-gray-400">{r.category}</span>
                  </td>
                  <td className="px-4 py-3">{r.vendor_name}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <Link to={`/outbound/purchase-orders/${r.po_id}`} className="font-mono font-semibold text-[#c1121f] hover:underline">{orderNo(r.po_id)}</Link>
                    {!r.approved && <Badge color="yellow" className="ml-2">Not approved</Badge>}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatDate(r.po_date)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{qty(r.ordered, r.unit_metric)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {qty(r.received, r.unit_metric)}
                    {r.short > 0 && <span className="block text-xs text-gray-400">{fmt(r.short)} short</span>}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums font-semibold">{qty(r.pending, r.unit_metric)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && !onOrder.length && (
            <p className="text-center text-sm text-gray-500 py-10">{needle ? 'Nothing matches the search.' : 'Every supplier order is fully received.'}</p>
          )}
        </div>
      </section>
    </div>
  );
}

function SkeletonRows({ cols }) {
  return Array.from({ length: 4 }).map((_, i) => (
    <tr key={`sk-${i}`} className="border-b border-gray-100">
      {Array.from({ length: cols }).map((__, j) => <td key={j} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td>)}
    </tr>
  ));
}
