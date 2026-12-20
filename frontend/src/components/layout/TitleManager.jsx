import { useEffect } from 'react';
import { useLocation, matchPath } from 'react-router-dom';

const BRAND = 'Royal Mart';

// Route -> page title. `null` means just the brand (dashboard / fallback).
// Order matters: most-specific paths first so e.g. `/purchase-orders/new`
// wins over `/purchase-orders/:poId` over `/purchase-orders`.
const TITLES = [
  ['/login', 'Login'],
  ['/force-reset', 'Reset Password'],
  ['/barcode-station/print/:id', (m) => `Labels · Batch #${m.params.id}`],
  ['/barcode-station', 'Barcode Station'],
  ['/dashboard', null],
  ['/admin/users', 'User Management'],
  ['/admin/roles', 'Roles & permissions'],
  ['/admin/purchase-config', 'Purchase Config'],
  ['/products', 'SKU Products'],
  ['/packaging-items', 'Packaging Items'],
  ['/procurement', 'Procurement Status'],
  ['/purchase-orders/new', 'Import PO'],
  ['/purchase-orders/:poId', (m) => `PO ${m.params.poId}`],
  ['/purchase-orders', 'Purchase Orders'],
  ['/order-summary', 'Order Summary'],
  ['/builty', 'Builty'],
  ['/grn', 'GRN'],
  ['/rtv', 'RTV'],
  ['/lead-time-report', 'Lead Time Report'],
  ['/balaji-builty', 'Balaji Builty'],
  ['/configurations', 'Configurations'],
  ['/outbound/purchase-orders/new', 'New Outbound PO'],
  ['/outbound/purchase-orders/:id', (m) => `Outbound PO ${m.params.id}`],
  ['/outbound/purchase-orders', 'Outbound Purchase Orders'],
  ['/outbound/stitching', 'Stitching'],
  ['/outbound/vendors', 'Outbound Vendors'],
  ['/stock/rates', 'Stock Rates'],
  ['/stock/status', 'Stock Status'],
  ['/stock', 'Current Stock'],
];

function resolveTitle(pathname) {
  for (const [pattern, title] of TITLES) {
    const match = matchPath({ path: pattern, end: true }, pathname);
    if (match) return typeof title === 'function' ? title(match) : title;
  }
  return null;
}

// Render-null component: keeps the document/tab title in sync with the route.
export default function TitleManager() {
  const { pathname } = useLocation();

  useEffect(() => {
    const title = resolveTitle(pathname);
    document.title = title ? `${title} · ${BRAND}` : BRAND;
  }, [pathname]);

  return null;
}
