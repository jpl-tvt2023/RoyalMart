import AppShell from '../../components/layout/AppShell';
import { useSessionState } from '../../hooks/useSessionState';
import { BARCODE_STATION_ON } from '../../utils/features';
import InHandTab from './InHandTab';
import InTransitTab from './InTransitTab';
import PurchaseOrdersTab from './PurchaseOrdersTab';

// Stocks -> Stock Status (migration 114, client 2026-12-20). The page whoever
// sees Procurement Status sees (no page key of its own), and read-only: which
// raw product an article counts as, and the minimums, are set on Admin ->
// Purchase Config -> Stock Setup.
//
//   In Hand                       the stock held at the latest FINISHED count
//                                 (T-1 -- today's count is not finished until
//                                 the evening), what Open marketplace POs still
//                                 need, and what is left after them: Short,
//                                 Below minimum, or OK. No overstock, by the
//                                 client's choice.
//   In Transit (stitching)        lots still at Processing, Stitching or
//                                 Packing.
//   In Transit (Purchase Orders)  supplier orders not yet fully received.
// Neither In Transit tab is ever added into In Hand.
//
// In Hand is left out while the Barcode Station, whose counts it reads, is
// paused (utils/features.js).

const TABS = [
  { key: 'hand', label: 'In Hand', subtitle: 'Stock at the last finished count, against what open POs still need', barcodeStation: true },
  { key: 'transit', label: 'In Transit (stitching)', subtitle: 'Goods still in the Stitching workflow — Processing, Stitching and Packing' },
  { key: 'orders', label: 'In Transit (Purchase Orders)', subtitle: 'Supplier orders (outbound POs) not yet fully received' },
].filter((t) => BARCODE_STATION_ON || !t.barcodeStation);

export default function StockStatusPage() {
  const [storedTab, setTab] = useSessionState('stockStatus.tab', 'hand');
  const current = TABS.find((t) => t.key === storedTab) || TABS[0];

  return (
    <AppShell>
      <div className="mb-4">
        <h1 className="text-2xl font-bold text-[#003049]">Stock Status</h1>
        <p className="text-gray-500 text-sm">{current.subtitle}</p>
      </div>

      <div className="flex gap-1 mb-4 border-b border-gray-200 overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap ${
              current.key === t.key ? 'border-[#c1121f] text-[#c1121f]' : 'border-transparent text-gray-500 hover:text-[#003049]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Keyed so a tab switch remounts rather than reusing the last tab's rows. */}
      {current.key === 'hand' && <InHandTab key="hand" />}
      {current.key === 'transit' && <InTransitTab key="transit" />}
      {current.key === 'orders' && <PurchaseOrdersTab key="orders" />}
    </AppShell>
  );
}
