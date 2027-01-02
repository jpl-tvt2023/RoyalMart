import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { AuthProvider } from './context/AuthContext';
import ProtectedRoute from './components/shared/ProtectedRoute';
import TitleManager from './components/layout/TitleManager';

import Login from './pages/Login';
import ForcePasswordReset from './pages/ForcePasswordReset';
import Dashboard from './pages/Dashboard';
import UserManagement from './pages/admin/UserManagement';
import PurchaseConfig from './pages/admin/PurchaseConfig';
import PurchaseOrdersList from './pages/PurchaseOrders/PurchaseOrdersList';
import PurchaseOrderImport from './pages/PurchaseOrders/PurchaseOrderImport';
import PurchaseOrderDetail from './pages/PurchaseOrders/PurchaseOrderDetail';
import OrderSummaryList from './pages/OrderSummary/OrderSummaryList';
import BuiltyList from './pages/Builty/BuiltyList';
import GRNList from './pages/GRN/GRNList';
import RTVList from './pages/RTV/RTVList';
import LeadTimeReport from './pages/LeadTime/LeadTimeReport';
import BalajiBuiltyList from './pages/BalajiBuilty/BalajiBuiltyList';
import ConfigurationsPage from './pages/Configurations/ConfigurationsPage';
import ProductList from './pages/products/ProductList';
import ProcurementPage from './pages/Procurement/ProcurementPage';
import OutboundVendorsPage from './pages/OutboundVendors/OutboundVendorsPage';
import OutboundPOList from './pages/OutboundPOs/OutboundPOList';
import StitchingPage from './pages/Stitching/StitchingPage';
import OutboundPODetail from './pages/OutboundPOs/OutboundPODetail';
import PackagingList from './pages/packaging/PackagingList';
import BarcodeStationPage from './pages/BarcodeStation/BarcodeStationPage';
import LabelPrintPage from './pages/BarcodeStation/LabelPrintPage';
import StationPaused from './pages/BarcodeStation/StationPaused';
import StockPage from './pages/Stock/StockPage';
import StockRatesPage from './pages/StockRates/StockRatesPage';
import StockStatusPage from './pages/StockStatus/StockStatusPage';
import { PAGE } from './utils/permissions';
import { BARCODE_STATION_ON } from './utils/features';
import RolesPermissions from './pages/admin/RolesPermissions';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <TitleManager />
        <Toaster
          position="top-center"
          containerStyle={{ top: 70 }}
          toastOptions={{
            duration: 3000,
            style: { fontSize: '14px', maxWidth: '420px' },
            success: { iconTheme: { primary: '#003049', secondary: '#fff' } },
            error: { iconTheme: { primary: '#c1121f', secondary: '#fff' } },
          }}
        />
        <Routes>
          <Route path="/login" element={<Login />} />

          {/* Public: the Barcode Station (098) has no portal login. It unlocks
              with its own PIN and talks to /api/station only. Paused for now
              (utils/features.js): both show a notice instead. */}
          <Route path="/barcode-station" element={BARCODE_STATION_ON ? <BarcodeStationPage /> : <StationPaused />} />
          <Route path="/barcode-station/print/:id" element={BARCODE_STATION_ON ? <LabelPrintPage /> : <StationPaused />} />

          <Route path="/force-reset" element={
            <ProtectedRoute><ForcePasswordReset /></ProtectedRoute>
          } />

          <Route path="/dashboard" element={
            <ProtectedRoute><Dashboard /></ProtectedRoute>
          } />

          <Route path="/admin/users" element={
            <ProtectedRoute adminOnly><UserManagement /></ProtectedRoute>
          } />

          <Route path="/admin/roles" element={
            <ProtectedRoute adminOnly><RolesPermissions /></ProtectedRoute>
          } />

          <Route path="/admin/purchase-config" element={
            <ProtectedRoute page={PAGE.PURCHASE_CONFIG}><PurchaseConfig /></ProtectedRoute>
          } />
          {/* Global Config was folded into Purchase Config — kept so existing links
              and bookmarks land somewhere useful instead of 404ing. */}
          <Route path="/admin/global-config" element={<Navigate to="/admin/purchase-config" replace />} />

          <Route path="/packaging-items" element={
            <ProtectedRoute page={PAGE.PACKAGING}><PackagingList /></ProtectedRoute>
          } />

          <Route path="/products" element={
            <ProtectedRoute page={PAGE.PRODUCTS}><ProductList /></ProtectedRoute>
          } />

          <Route path="/procurement" element={
            <ProtectedRoute page={PAGE.PROCUREMENT}><ProcurementPage /></ProtectedRoute>
          } />

          <Route path="/purchase-orders" element={
            <ProtectedRoute page={PAGE.PURCHASE_ORDERS}><PurchaseOrdersList /></ProtectedRoute>
          } />
          <Route path="/purchase-orders/new" element={
            <ProtectedRoute page={PAGE.PURCHASE_ORDERS} level="edit"><PurchaseOrderImport /></ProtectedRoute>
          } />
          <Route path="/purchase-orders/:poId" element={
            <ProtectedRoute page={PAGE.PURCHASE_ORDERS}><PurchaseOrderDetail /></ProtectedRoute>
          } />

          <Route path="/order-summary" element={
            <ProtectedRoute page={PAGE.ORDER_SUMMARY}><OrderSummaryList /></ProtectedRoute>
          } />

          <Route path="/builty" element={
            <ProtectedRoute page={PAGE.BUILTY}><BuiltyList /></ProtectedRoute>
          } />

          <Route path="/grn" element={
            <ProtectedRoute page={PAGE.GRN}><GRNList /></ProtectedRoute>
          } />

          <Route path="/rtv" element={
            <ProtectedRoute page={PAGE.RTV}><RTVList /></ProtectedRoute>
          } />

          <Route path="/lead-time-report" element={
            <ProtectedRoute page={PAGE.LEAD_TIME}><LeadTimeReport /></ProtectedRoute>
          } />
          <Route path="/balaji-builty" element={
            <ProtectedRoute page={PAGE.BALAJI_BUILTY}><BalajiBuiltyList /></ProtectedRoute>
          } />

          <Route path="/configurations" element={
            <ProtectedRoute page={PAGE.MASTERS}><ConfigurationsPage /></ProtectedRoute>
          } />

          <Route path="/outbound/purchase-orders" element={
            <ProtectedRoute page={PAGE.OUTBOUND_POS}><OutboundPOList /></ProtectedRoute>
          } />
          <Route path="/outbound/purchase-orders/new" element={
            <ProtectedRoute page={PAGE.OUTBOUND_POS} level="edit"><OutboundPODetail /></ProtectedRoute>
          } />
          <Route path="/outbound/purchase-orders/:id" element={
            <ProtectedRoute page={PAGE.OUTBOUND_POS}><OutboundPODetail /></ProtectedRoute>
          } />
          <Route path="/outbound/stitching" element={
            <ProtectedRoute page={PAGE.STITCHING}><StitchingPage /></ProtectedRoute>
          } />
          <Route path="/outbound/vendors" element={
            <ProtectedRoute page={PAGE.OUTBOUND_VENDORS}><OutboundVendorsPage /></ProtectedRoute>
          } />
          {/* Stock from the daily counts (102). Two pages, one route: Current
              stock (PAGE.STOCK) and Stock value (PAGE.STOCK_VALUE) -- either
              opens it, and the page shows the tabs held. Rupees on Stock value
              are Admin/Owner only, enforced by the server. Paused with the
              Barcode Station, whose counts it reads, and so are the rates. */}
          <Route path="/stock" element={BARCODE_STATION_ON
            ? <ProtectedRoute page={[PAGE.STOCK, PAGE.STOCK_VALUE]}><StockPage /></ProtectedRoute>
            : <Navigate to="/dashboard" replace />} />
          {/* The stock rate card (109): rupees per article, Admin/Owner only. */}
          <Route path="/stock/rates" element={BARCODE_STATION_ON
            ? <ProtectedRoute adminOnly><StockRatesPage /></ProtectedRoute>
            : <Navigate to="/dashboard" replace />} />
          {/* Stock Status (114): T-1 stock against open POs, and what is in
              transit. Whoever sees Procurement Status sees it -- no key of its own. */}
          <Route path="/stock/status" element={
            <ProtectedRoute page={PAGE.PROCUREMENT}><StockStatusPage /></ProtectedRoute>
          } />

          {/* Legacy routes redirect to current ones */}
          <Route path="/couriers"         element={<Navigate to="/configurations" replace />} />
          <Route path="/dispatch-summary" element={<Navigate to="/order-summary"  replace />} />
          <Route path="/skus"             element={<Navigate to="/products"       replace />} />

          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
