import { useSearchParams } from 'react-router-dom';
import AppShell from '../../components/layout/AppShell';
import MasterTab from '../Configurations/MasterTab';
import OutboundProductsTab from '../Configurations/OutboundProductsTab';
import StitchingPrefixesTab from '../Configurations/StitchingPrefixesTab';
import StitchingPartiesTab from '../Configurations/StitchingPartiesTab';
import WarehousesTab from '../Configurations/WarehousesTab';
import BarcodeStationTab from '../Configurations/BarcodeStationTab';
import FloorsTab from '../Configurations/FloorsTab';
import StockSetupTab from '../Configurations/StockSetupTab';
import { useSessionState } from '../../hooks/useSessionState';
import { useRBAC } from '../../hooks/useRBAC';
import { PAGE } from '../../utils/permissions';
import { BARCODE_STATION_ON } from '../../utils/features';
import {
  listCompanies, createCompany, updateCompany, deleteCompany,
} from '../../api/companies.api';

// `barcodeStation` tabs are left out while the station is paused (utils/features.js).
const TABS = [
  { key: 'global', label: 'Global' },
  { key: 'outboundProducts', label: 'Outbound Product List' },
  { key: 'stitchingPrefixes', label: 'Stitching Prefixes' },
  { key: 'stitchingParties', label: 'Stitching Parties' },
  { key: 'warehouses', label: 'Warehouses' },
  { key: 'floors', label: 'Floors', barcodeStation: true },
  // What Stocks -> Stock Status reads: article -> raw product links and the
  // minimums (114, client 2026-12-20 -- "on a separate page").
  { key: 'stockSetup', label: 'Stock Setup', barcodeStation: true },
  // The PIN stays with Admin/Owner even when Purchase Config is given to a role (111).
  { key: 'barcodeStation', label: 'Barcode Station', adminOnly: true, barcodeStation: true },
].filter((t) => BARCODE_STATION_ON || !t.barcodeStation);

const SUBTITLES = {
  global: 'Company master data',
  outboundProducts: 'The Category · Item Name · Unit Metric taxonomy that packaging products are onboarded against',
  stitchingPrefixes: 'Incoming-number prefixes, and the processing stage each one records',
  stitchingParties: 'Who material is sent to, and which jobs each party may be given',
  warehouses: 'Our own warehouses — where finished stock sits at the end of the Stitching chain',
  floors: 'Where Barcode Station stock is — the floor each pack was last scanned on, and the warehouse each floor is in',
  stockSetup: 'Which raw product each stickered article counts as, and the minimum stock to keep — used by Stocks → Stock Status',
  barcodeStation: 'The public page warehouse staff label incoming stock on: its PIN, label page and link',
};

export default function PurchaseConfig() {
  const { isAdmin } = useRBAC();
  const tabs = TABS.filter(t => !t.adminOnly || isAdmin);
  const [storedTab, setTab] = useSessionState('purchaseConfig.tab', 'global');
  // A deep link (?tab=stockSetup, from Stock Status) wins over the remembered
  // tab until a tab is clicked, which also drops it from the address.
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab');
  const wanted = urlTab && tabs.some(t => t.key === urlTab) ? urlTab : storedTab;
  // A session that stored a tab key from an earlier layout would otherwise render
  // no body and highlight no button.
  const tab = tabs.some(t => t.key === wanted) ? wanted : 'global';
  const pickTab = (key) => {
    setTab(key);
    if (urlTab) setSearchParams({}, { replace: true });
  };

  return (
    <AppShell>
      <div className="mb-4">
        <h1 className="text-2xl font-bold text-[#003049]">Purchase Config</h1>
        <p className="text-gray-500 text-sm">{SUBTITLES[tab]}</p>
      </div>

      <div className="flex gap-1 mb-4 border-b border-gray-200">
        {tabs.map(t => (
          <button
            key={t.key}
            type="button"
            onClick={() => pickTab(t.key)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${tab === t.key ? 'border-[#c1121f] text-[#c1121f]' : 'border-transparent text-gray-500 hover:text-[#003049]'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'global' && (
        <MasterTab
          label="Company"
          labelPlural="companies"
          entityType="company"
          listFn={listCompanies}
          createFn={createCompany}
          updateFn={updateCompany}
          deleteFn={deleteCompany}
          editPage={PAGE.PURCHASE_CONFIG}
        />
      )}
      {tab === 'outboundProducts' && <OutboundProductsTab />}
      {tab === 'stitchingPrefixes' && <StitchingPrefixesTab />}
      {tab === 'stitchingParties' && <StitchingPartiesTab />}
      {tab === 'warehouses' && <WarehousesTab />}
      {tab === 'floors' && <FloorsTab />}
      {tab === 'stockSetup' && <StockSetupTab />}
      {tab === 'barcodeStation' && <BarcodeStationTab />}
    </AppShell>
  );
}
