import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Download } from 'lucide-react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { getInTransitPurchaseOrders } from '../../api/stockStatus.api';
import { formatDate } from '../../utils/formatters';
import { downloadRows, fmt, orderNo, qty, toastMessage } from './stockStatusHelpers';

// IN TRANSIT (PURCHASE ORDERS) (migration 114, its own tab since 2026-12-20):
// supplier orders not yet fully received -- every outbound PO line, on a PO
// that is not Deleted, whose ordered qty is more than what was received plus
// what was marked short. In the line's own unit. Never added into In Hand.

const COLS = 7;
const article = (r) => (r.variant ? `${r.item_name} · ${r.variant}` : r.item_name);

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

const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30';

export default function PurchaseOrdersTab() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    getInTransitPurchaseOrders()
      .then(setData)
      .catch((err) => toast.error(toastMessage(err, 'Could not load the supplier orders in transit')))
      .finally(() => setLoading(false));
  }, []);

  const needle = search.trim().toLowerCase();
  const rows = (data?.rows || [])
    .filter((r) => !needle || `${r.category} ${article(r)} ${r.vendor_name}`.toLowerCase().includes(needle));
  const poCount = new Set(rows.map((r) => r.po_id)).size;
  const notApproved = new Set(rows.filter((r) => !r.approved).map((r) => r.po_id)).size;

  const tiles = [
    { label: 'Lines pending', value: rows.length },
    { label: 'Purchase orders', value: poCount },
    { label: 'Not approved', value: notApproved, warn: notApproved > 0 },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid grid-cols-3 gap-3 flex-1 min-w-[18rem]">
          {tiles.map((t) => (
            <div key={t.label} className={`bg-white rounded-xl border p-4 ${t.warn ? 'border-amber-300' : 'border-gray-200'}`}>
              <p className="text-xs font-medium text-gray-500">{t.label}</p>
              <p className={`text-xl font-bold tabular-nums ${t.warn ? 'text-amber-700' : 'text-[#003049]'}`}>{loading ? '…' : fmt(t.value)}</p>
            </div>
          ))}
        </div>
        <label className="block w-64">
          <span className="block text-xs font-medium text-gray-600 mb-1">Search</span>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Article or vendor" className={inputCls} />
        </label>
      </div>

      <section className="bg-white rounded-xl border border-gray-200">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-gray-100">
          <div>
            <h2 className="text-base font-semibold text-[#003049]">On order from suppliers</h2>
            <p className="text-xs text-gray-500">
              Outbound PO lines not yet fully received — <Link to="/outbound/purchase-orders" className="text-[#c1121f] hover:underline">open Outbound Purchase Orders</Link>
            </p>
          </div>
          <Button variant="outline" disabled={loading} onClick={() => (rows.length ? downloadRows('on-order', ON_ORDER_COLUMNS, rows) : toast('Nothing to export'))}>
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
              {loading && Array.from({ length: 4 }).map((_, i) => (
                <tr key={`sk-${i}`} className="border-b border-gray-100">
                  {Array.from({ length: COLS }).map((__, j) => <td key={j} className="px-4 py-3"><div className="h-4 bg-gray-100 rounded animate-pulse" /></td>)}
                </tr>
              ))}
              {!loading && rows.map((r) => (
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
          {!loading && !rows.length && (
            <p className="text-center text-sm text-gray-500 py-10">{needle ? 'Nothing matches the search.' : 'Every supplier order is fully received.'}</p>
          )}
        </div>
      </section>
    </div>
  );
}
