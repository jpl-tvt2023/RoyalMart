import AppShell from '../../components/layout/AppShell';
import { useSessionState } from '../../hooks/useSessionState';
import { useRBAC } from '../../hooks/useRBAC';
import { PAGE } from '../../utils/permissions';
import InStockTab from './InStockTab';
import InTransitTab from './InTransitTab';
import PurchaseOrdersTab from './PurchaseOrdersTab';

// THE STOCK PAGE (2027-01-02): one page in place of Current Stock, Stock Value
// and Stock Status.
//
//   In stock     what the daily counts on the Barcode Station found, with what
//                open POs need and what it is worth beside it
//   In transit   goods on the way, never added into stock: lots still in the
//                Stitching workflow, and supplier orders not yet received --
//                for whoever sees Procurement Status
//
// Whoever holds Stock, Stock on past days or Procurement Status opens it; each
// sees their own columns (InStockTab), and the server sends no others.

const TABS = [
  { key: 'stock', label: 'In stock' },
  { key: 'transit', label: 'In transit', page: PAGE.PROCUREMENT },
];

const LISTS = [
  { key: 'stitching', label: 'Stitching' },
  { key: 'orders', label: 'Purchase orders' },
];

export default function StockPage() {
  const { can } = useRBAC();
  const [storedTab, setTab] = useSessionState('stock.tab', 'stock');
  const [list, setList] = useSessionState('stock.transitList', 'stitching');
  const tabs = TABS.filter((t) => !t.page || can(t.page));
  const tab = tabs.some((t) => t.key === storedTab) ? storedTab : 'stock';

  return (
    <AppShell>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h1 className="text-2xl font-bold text-[#003049]">Stock</h1>
        {tabs.length > 1 && <Choice options={tabs} value={tab} onPick={setTab} label="Show" />}
      </div>

      {tab === 'stock' && <InStockTab />}
      {tab === 'transit' && (
        <div className="space-y-4">
          <Choice options={LISTS} value={list} onPick={setList} label="List" />
          {list === 'orders' ? <PurchaseOrdersTab /> : <InTransitTab />}
        </div>
      )}
    </AppShell>
  );
}

function Choice({ options, value, onPick, label }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg border border-gray-200 bg-white p-1">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={o.key === value}
          onClick={() => onPick(o.key)}
          className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
            o.key === value ? 'bg-[#003049] text-white' : 'text-gray-600 hover:text-[#003049]'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
