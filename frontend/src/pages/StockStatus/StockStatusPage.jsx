import AppShell from '../../components/layout/AppShell';
import { useSessionState } from '../../hooks/useSessionState';
import InHandTab from './InHandTab';
import InTransitTab from './InTransitTab';

// Stocks -> Stock Status (migration 114, client 2026-12-20). The page whoever
// sees Procurement Status sees (no page key of its own).
//
//   In Hand     the stock held at the latest FINISHED count (T-1 -- today's
//               count is not finished until the evening), what Open
//               marketplace POs still need, and what is left after them:
//               Short, Below minimum, or OK. No overstock, by the client's
//               choice. Raw products take their stock from the articles linked
//               to them (Link articles).
//   In Transit  goods on the way, never added into In Hand: lots still at
//               Processing, Stitching or Packing, and supplier orders not yet
//               received.

const TABS = [
  { key: 'hand', label: 'In Hand', subtitle: 'Stock at the last finished count, against what open POs still need' },
  { key: 'transit', label: 'In Transit (stitching)', subtitle: 'Goods still in the Stitching workflow, and supplier orders not yet received' },
];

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
    </AppShell>
  );
}
