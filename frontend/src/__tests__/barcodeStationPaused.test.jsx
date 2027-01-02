import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QUEUE_KEY } from '../utils/scanQueue';

// The Barcode Station is paused until further notice (utils/features.js). The
// switch is read when the modules load, so each test sets it, then imports.
vi.mock('../api/roles.api');
vi.mock('../components/layout/AppShell', () => ({ default: ({ children }) => <main>{children}</main> }));
vi.mock('../hooks/useRBAC', () => ({ useRBAC: () => ({ isAdmin: true, can: () => true, canEditPage: () => true }) }));
vi.mock('../pages/Configurations/MasterTab', () => ({ default: () => null }));
vi.mock('../pages/StockStatus/InHandTab', () => ({ default: () => <p>in hand body</p> }));
vi.mock('../pages/StockStatus/InTransitTab', () => ({ default: () => <p>in transit body</p> }));
vi.mock('../pages/StockStatus/PurchaseOrdersTab', () => ({ default: () => <p>orders body</p> }));

const switchTo = (value) => {
  vi.stubEnv('VITE_BARCODE_STATION_ENABLED', value);
  vi.resetModules();
};
const load = async (path) => (await path()).default;
const menuOf = (nav, label) => nav.find((e) => e.label === label).children.map((c) => c.label);
const inRouter = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent);

beforeEach(() => { sessionStorage.clear(); window.history.pushState({}, '', '/'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('the menu', () => {
  test('paused: Stocks holds Stock Status alone', async () => {
    switchTo('');
    const { NAV } = await import('../utils/roles');
    expect(menuOf(NAV, 'Stocks')).toEqual(['Stock Status']);
  });

  test('on: all three are back', async () => {
    switchTo('true');
    const { NAV } = await import('../utils/roles');
    expect(menuOf(NAV, 'Stocks')).toEqual(['Current Stock', 'Stock Status', 'Stock Rates']);
  });
});

// The first import of the whole App is slow on a cold run, hence the timeout.
describe('the station page', { timeout: 30000 }, () => {
  test.each(['/barcode-station', '/barcode-station/print/7'])('paused: %s shows the notice and drops unsent scans', async (path) => {
    switchTo('');
    localStorage.setItem(QUEUE_KEY, JSON.stringify([{ floor_id: 1, operator: 'Ramesh', key: '12345678' }]));
    window.history.pushState({}, '', path);
    const App = await load(() => import('../App'));
    render(<App />);
    expect(await screen.findByRole('heading', { name: /barcode station is paused/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/station pin/i)).not.toBeInTheDocument();
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();
  });

  test('on: it asks for the PIN', async () => {
    switchTo('true');
    window.history.pushState({}, '', '/barcode-station');
    const App = await load(() => import('../App'));
    render(<App />);
    expect(await screen.findByLabelText(/station pin/i)).toBeInTheDocument();
  });

  test.each(['/stock', '/stock/rates'])('paused: %s leaves for the Dashboard', async (path) => {
    switchTo('');
    window.history.pushState({}, '', path);
    const App = await load(() => import('../App'));
    render(<App />);
    // Nobody is signed in here, so the Dashboard sends them on to the login.
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
  });
});

describe('tabs', () => {
  test('paused: Stock Status opens on In Transit, even if In Hand was the last one open', async () => {
    switchTo('');
    const StockStatusPage = await load(() => import('../pages/StockStatus/StockStatusPage'));
    inRouter(<StockStatusPage />);
    expect(buttons()).toEqual(['In Transit (stitching)', 'In Transit (Purchase Orders)']);
    expect(screen.getByText('in transit body')).toBeInTheDocument();
  });

  test('paused: Purchase Config has no Floors, Stock Setup or Barcode Station', async () => {
    switchTo('');
    const PurchaseConfig = await load(() => import('../pages/admin/PurchaseConfig'));
    inRouter(<PurchaseConfig />);
    expect(buttons()).toEqual(['Global', 'Outbound Product List', 'Stitching Prefixes', 'Stitching Parties', 'Warehouses']);
  });

  test('on: both have every tab', async () => {
    switchTo('true');
    const StockStatusPage = await load(() => import('../pages/StockStatus/StockStatusPage'));
    const first = inRouter(<StockStatusPage />);
    expect(buttons()).toHaveLength(3);
    first.unmount();
    const PurchaseConfig = await load(() => import('../pages/admin/PurchaseConfig'));
    inRouter(<PurchaseConfig />);
    expect(buttons()).toEqual(expect.arrayContaining(['Floors', 'Stock Setup', 'Barcode Station']));
  });
});

describe('Roles & permissions', () => {
  const CATALOG = [
    { key: 'grn', group: 'Inbound', label: 'GRN', levels: ['view', 'edit'] },
    { key: 'stock', group: 'Stocks', label: 'Current Stock', levels: ['view'] },
    { key: 'stock_value', group: 'Stocks', label: 'Stock Value', levels: ['view'] },
  ];
  const LOCKED = [
    { key: 'users', group: 'Admin', label: 'User Management' },
    { key: 'stock_rates', group: 'Stocks', label: 'Stock Rates' },
    { key: 'barcode_station_settings', group: 'Admin', label: 'Barcode Station settings (PIN)' },
  ];
  // Holds Current Stock, not Stock Value.
  const ROLE = { id: 9, name: 'Store Desk', kind: 'access', is_system: false, user_count: 1, updated_at: null, pages: { stock: 'view' } };

  const open = async () => {
    const api = await import('../api/roles.api');
    api.listRoles.mockResolvedValue({ roles: [ROLE], catalog: CATALOG, locked: LOCKED });
    api.setRolePermissions.mockReset().mockResolvedValue({});
    const RolesPermissions = await load(() => import('../pages/admin/RolesPermissions'));
    inRouter(<RolesPermissions />);
    await screen.findByText('GRN');
    return api;
  };

  test.each([
    ['one tick', /see GRN/i, 'checkbox', { grn: 'view' }],
    ['Edit all', 'Edit all', 'button', { grn: 'edit' }],
    ['See all', 'See all', 'button', { grn: 'view' }],
  ])('paused: the stock rows are hidden, and %s saves them as they were', async (_, name, role, changed) => {
    switchTo('');
    const api = await open();
    const user = userEvent.setup();
    for (const label of ['Current Stock', 'Stock Value', 'Stock Rates', 'Barcode Station settings (PIN)']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
    expect(screen.getByText('User Management')).toBeInTheDocument();

    await user.click(screen.getByRole(role, { name }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(api.setRolePermissions).toHaveBeenCalledWith(9, { stock: 'view', stock_value: null, ...changed });
  });

  test('paused: Clear keeps them too', async () => {
    switchTo('');
    const api = await open();
    const user = userEvent.setup();
    await user.click(screen.getByRole('checkbox', { name: /see GRN/i }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    // Back to what was saved: Current Stock is still held, so nothing to save.
    expect(screen.getByRole('button', { name: /save changes/i })).toBeDisabled();
    expect(api.setRolePermissions).not.toHaveBeenCalled();
  });

  test('on: the rows are back, and Clear clears them', async () => {
    switchTo('true');
    const api = await open();
    const user = userEvent.setup();
    expect(screen.getByText('Current Stock')).toBeInTheDocument();
    expect(screen.getByText('Stock Rates')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(api.setRolePermissions).toHaveBeenCalledWith(9, { grn: null, stock: null, stock_value: null });
  });
});
