import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import PurchaseOrderDetail from '../PurchaseOrderDetail';
import PurchaseOrderImport from '../PurchaseOrderImport';
import * as api from '../../../api/marketplacePO.api';

// ROMS never displays what a PO line costs (the user, 2026-12-26). The rate and
// GST % a file prints pass through the import preview to be kept for RAMS
// (migration 116), so the pages are checked with lines that carry them.
vi.mock('../../../api/marketplacePO.api');
vi.mock('../../../api/vendors.api', () => ({ listVendors: vi.fn(async () => [{ id: 1, name: 'Scootsy', is_active: 1, has_parser: true }]) }));
vi.mock('../../../api/cities.api', () => ({ listCities: vi.fn(async () => [{ id: 1, name: 'Pune', is_active: 1 }]) }));
vi.mock('../../../api/productVendorCodes.api', () => ({ getVendorCodes: vi.fn(async () => ({ data: [] })) }));
vi.mock('../../../components/layout/AppShell', () => ({ default: ({ children }) => <main>{children}</main> }));
vi.mock('../../../hooks/useRBAC', () => ({ useRBAC: () => ({ canEditPage: () => true }), default: () => ({ canEditPage: () => true }) }));

const LINES = [{ line_no: 1, item_code: '284552', internal_sku_code: 'FDGSK001', qty: 20, rate: 73.4973, gst_pct: 5 }];
const PO = { vendor: 'Scootsy', vendor_po_id: 'MBJPO1', po_date: '2026-12-26', city: 'Pune', lines: LINES };
const MONEY = /73\.49|1469|1543|\brate\b|\bgst\b|\btax\b|\bamount\b|\bprice\b|₹/i;

beforeEach(() => {
  api.parsePreview.mockResolvedValue(PO);
  api.getPO.mockResolvedValue({ po_id: 'S1', ...PO });
  api.listPartyNames.mockResolvedValue([]);
  api.commitPO.mockResolvedValue({ po_id: 'S1' });
});

describe('PO pages show no rate, tax or amount', () => {
  test('the import preview, which still sends them on when it is saved', async () => {
    const user = userEvent.setup();
    const { container } = render(<MemoryRouter><PurchaseOrderImport /></MemoryRouter>);
    await screen.findByRole('option', { name: 'Scootsy' });
    await user.selectOptions(screen.getByRole('combobox'), 'Scootsy');
    await user.upload(container.querySelector('input[type="file"]'), new File(['x'], 'po.pdf', { type: 'application/pdf' }));
    await user.click(screen.getByRole('button', { name: /parse/i }));
    expect(await screen.findByDisplayValue('284552')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(MONEY);
    for (const input of container.querySelectorAll('input')) expect(input.value).not.toMatch(MONEY);

    await user.click(screen.getByRole('button', { name: /approve & save/i }));
    expect(api.commitPO).toHaveBeenCalledWith(expect.objectContaining({ lines: [expect.objectContaining({ rate: 73.4973, gst_pct: 5 })] }));
  });

  test('the PO page', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/purchase-orders/S1']}>
        <Routes><Route path="/purchase-orders/:poId" element={<PurchaseOrderDetail />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByDisplayValue('284552')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(MONEY);
    for (const input of container.querySelectorAll('input')) expect(input.value).not.toMatch(MONEY);
  });
});
