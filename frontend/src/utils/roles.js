import {
  LayoutDashboard, ClipboardList, Package, Truck, ClipboardCheck, Timer,
  Tag, Settings, Users, SlidersHorizontal,
  ShoppingCart, PackageSearch, PackageOpen, Send, Store, Building2, Boxes, Scissors, Undo2, IndianRupee, Warehouse,
  ShieldCheck, Gauge,
} from 'lucide-react';
import { PAGE, userCan } from './permissions';
import { BARCODE_STATION_ON } from './features';

export const ROLES = {
  ADMIN: 'Admin',
  OWNER: 'Owner',
  EMPLOYEE: 'Employee',
  OFFICE_POC: 'Office_POC',
  WAREHOUSE_POC: 'Warehouse_POC',
  PURCHASE_HEAD: 'Purchase_Head',
};

// The six SYSTEM roles (MIRRORED in backend/src/middleware/rbac.js). Since 111
// roles are data -- Admins add their own on Admin -> Roles & permissions --
// and what a role opens is set there, page by page.
//   Admin / Owner   -- every page, plus the locked Admin pages.
//   Employee        -- the pages set for it (seeded to every non-Admin page).
//   Office_POC / Warehouse_POC / Purchase_Head -- assignment-qualifier tags:
//                      who may be picked as a PO's POC, Checked By or
//                      Approved By. No pages by default.
export const BASE_ROLES = [ROLES.ADMIN, ROLES.OWNER, ROLES.EMPLOYEE];
export const TAG_ROLES = [ROLES.OFFICE_POC, ROLES.WAREHOUSE_POC, ROLES.PURCHASE_HEAD];

export const ALL_ROLES = [...BASE_ROLES, ...TAG_ROLES];
export const ADMIN_ONLY = [ROLES.ADMIN, ROLES.OWNER];

/**
 * Grouped navigation. Each entry is either a LEAF
 *   { label, path, icon, description?, page | adminOnly | always }
 * or a GROUP
 *   { label, icon, children: [leaf, ...] }
 * `page` is a key from utils/permissions.js -- the leaf shows when the user
 * may see that page. `adminOnly` is Admin/Owner. `always` is everyone.
 * A group is visible when at least one child is visible to the user.
 * `barcodeStation` leaves are left out while the Barcode Station is paused
 * (utils/features.js).
 */
const withoutPaused = (entries) => (BARCODE_STATION_ON ? entries : entries.map((e) => (
  e.children ? { ...e, children: e.children.filter((c) => !c.barcodeStation) } : e
)));

export const NAV = withoutPaused([
  {
    label: 'Dashboard',
    path: '/dashboard',
    icon: LayoutDashboard,
    always: true,
  },
  {
    label: 'Inbound',
    icon: ClipboardList,
    children: [
      {
        label: 'Purchase Orders',
        path: '/purchase-orders',
        icon: ClipboardList,
        description: 'Import & manage marketplace POs',
        page: PAGE.PURCHASE_ORDERS,
      },
      {
        label: 'Order Summary',
        path: '/order-summary',
        icon: Package,
        description: 'Dispatch, courier & tracking',
        page: PAGE.ORDER_SUMMARY,
      },
      {
        label: 'Builty',
        path: '/builty',
        icon: Truck,
        description: 'Transport / LR documents',
        page: PAGE.BUILTY,
      },
      {
        label: 'GRN',
        path: '/grn',
        icon: ClipboardCheck,
        description: 'Goods receipt & discrepancies',
        page: PAGE.GRN,
      },
      {
        label: 'RTV',
        path: '/rtv',
        icon: Undo2,
        description: 'Returns from the marketplaces, to credit note',
        page: PAGE.RTV,
      },
      {
        label: 'Lead Time Report',
        path: '/lead-time-report',
        icon: Timer,
        description: 'PO → dispatch → GRN turnaround',
        page: PAGE.LEAD_TIME,
      },
      {
        label: 'Balaji Builty',
        path: '/balaji-builty',
        icon: Truck,
        description: 'Builty entries filled in by hand',
        page: PAGE.BALAJI_BUILTY,
      },
    ],
  },
  {
    label: 'Outbound',
    icon: Send,
    children: [
      {
        label: 'Procurement Status',
        path: '/procurement',
        icon: PackageSearch,
        description: 'Materials to order for pending POs',
        page: PAGE.PROCUREMENT,
      },
      {
        label: 'Purchase Orders',
        path: '/outbound/purchase-orders',
        icon: ShoppingCart,
        description: 'Purchase orders to outbound vendors',
        page: PAGE.OUTBOUND_POS,
      },
      {
        label: 'Stitching',
        path: '/outbound/stitching',
        icon: Scissors,
        description: 'Stage-wise tracking, Processing through to our warehouses',
        page: PAGE.STITCHING,
      },
    ],
  },
  {
    // Barcode Station stock (102, 109): what the daily counts found, and what
    // it is worth. Current Stock opens on either of its pages (Current stock,
    // Stock value -- the rupees on it are Admin/Owner only). Stock Rates is
    // Admin/Owner only.
    label: 'Stocks',
    icon: Warehouse,
    children: [
      {
        label: 'Current Stock',
        path: '/stock',
        icon: Boxes,
        description: 'Stickered stock from the daily counts, today or on any past day',
        page: [PAGE.STOCK, PAGE.STOCK_VALUE],
        barcodeStation: true,
      },
      {
        // Stock Status (114): the page whoever sees Procurement Status sees.
        label: 'Stock Status',
        path: '/stock/status',
        icon: Gauge,
        // In Hand pauses with the Barcode Station; the In Transit tabs stay.
        description: BARCODE_STATION_ON
          ? 'Stock against open POs — what is short or below its minimum — and what is in transit'
          : 'What is in transit — at Stitching, and on supplier orders',
        page: PAGE.PROCUREMENT,
      },
      {
        label: 'Stock Rates',
        path: '/stock/rates',
        icon: IndianRupee,
        description: "Today's price per article — what stock is valued at",
        adminOnly: true,
        barcodeStation: true,
      },
    ],
  },
  {
    label: 'Configurations',
    icon: SlidersHorizontal,
    children: [
      {
        label: 'SKU Products',
        path: '/products',
        icon: Tag,
        description: 'SKUs, raw products & vendor mappings',
        page: PAGE.PRODUCTS,
      },
      {
        label: 'Cities, Vendors & Masters',
        path: '/configurations',
        icon: Store,
        description: 'Cities, vendors, couriers & categories',
        page: PAGE.MASTERS,
      },
      {
        label: 'Packaging Items',
        path: '/packaging-items',
        icon: Boxes,
        description: 'Master packaging article catalog',
        page: PAGE.PACKAGING,
      },
      {
        label: 'Outbound Vendors',
        path: '/outbound/vendors',
        icon: PackageOpen,
        description: 'Outbound vendor master & article mappings',
        page: PAGE.OUTBOUND_VENDORS,
      },
    ],
  },
  {
    label: 'Admin',
    icon: Settings,
    children: [
      {
        label: 'User Management',
        path: '/admin/users',
        icon: Users,
        description: 'Accounts, roles, deactivation',
        adminOnly: true,
      },
      {
        label: 'Roles & permissions',
        path: '/admin/roles',
        icon: ShieldCheck,
        description: 'Which pages each role may see and edit',
        adminOnly: true,
      },
      {
        label: 'Purchase Config',
        path: '/admin/purchase-config',
        icon: Building2,
        description: 'Company master data & outbound product list',
        page: PAGE.PURCHASE_CONFIG,
      },
    ],
  },
]);

// May `user` see this NAV leaf (or route)?
export function canSeeLeaf(user, leaf) {
  if (!user) return false;
  if (leaf.always) return true;
  const isAdmin = Boolean(user.isAdmin) || (user.roles || []).some((r) => ADMIN_ONLY.includes(r));
  if (leaf.adminOnly) return isAdmin;
  return userCan(user, leaf.page, 'view');
}
