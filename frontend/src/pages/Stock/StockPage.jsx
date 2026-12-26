import AppShell from '../../components/layout/AppShell';
import { useSessionState } from '../../hooks/useSessionState';
import { useRBAC } from '../../hooks/useRBAC';
import { PAGE } from '../../utils/permissions';
import CurrentStockTab from './CurrentStockTab';
import StockValueTab from './StockValueTab';

// Stock from the daily counts on the Barcode Station (migrations 102, 103).
//
// Nothing records goods leaving, so stock is read off the counts. The count is
// the IST day: every scan that day joins it, and midnight finishes it. A pack
// seen before and missing from a finished day is Out at once; one scanned
// today is In Stock straight away. Looking BACK at a past day, a pack the
// scanner missed that day but saw before and after it was there all along,
// and counts on that day (client, 2026-12-20).
//
// Two tabs, each its own page on Roles & permissions (111, 2026-12-20):
//   Current stock  (PAGE.STOCK)        live stock per article, its floors on a click
//   Stock value    (PAGE.STOCK_VALUE)  per warehouse and article, live or any
//                                      past count day -- rupees (rates, values,
//                                      the cards) for Admin/Owner ONLY; the
//                                      server never sends them to anyone else.
// The per-day Counts, Missed scans and the Cross-check were dropped at the
// client's request (2026-12-20).

const TABS = [
  { key: 'current', page: PAGE.STOCK, label: 'Current stock', subtitle: 'What the counts found, per article — click one for its floors; today’s scans included' },
  { key: 'value', page: PAGE.STOCK_VALUE, label: 'Stock value', subtitle: 'Stock per warehouse and article, today or on any past count day' },
];

export default function StockPage() {
  const { can, isAdmin } = useRBAC();
  const [storedTab, setTab] = useSessionState('stock.tab', 'current');
  const tabs = TABS.filter((t) => can(t.page));
  const current = tabs.find((t) => t.key === storedTab) || tabs[0];

  return (
    <AppShell>
      <div className="mb-4">
        <h1 className="text-2xl font-bold text-[#003049]">Current Stock</h1>
        <p className="text-gray-500 text-sm">
          {current?.key === 'value' && isAdmin
            ? 'What the stock is worth in rupees, per warehouse and article, at the rates in force on the day'
            : current?.subtitle}
        </p>
      </div>

      {tabs.length > 1 && (
        <div className="flex gap-1 mb-4 border-b border-gray-200 overflow-x-auto">
          {tabs.map((t) => (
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
      )}

      {/* Keyed so a tab switch remounts rather than reusing the last tab's rows. */}
      {current?.key === 'current' && <CurrentStockTab key="current" isAdmin={isAdmin} />}
      {current?.key === 'value' && <StockValueTab key="value" isAdmin={isAdmin} />}
    </AppShell>
  );
}
