import { describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import BillFilesCell from '../BillFilesCell';

vi.mock('../BillFilesModal', () => ({ default: () => null }));

// The bill cell on a receipt or challan row (client, 2026-12-20): a lot
// without its bill must stand out, with a camera and the words "Add bill".
describe('BillFilesCell', () => {
  test('no bill: an "Add bill" button', () => {
    render(<BillFilesCell src="receipt" id={1} poId={1} count={0} />);
    expect(screen.getByRole('button', { name: /add bill/i })).toBeInTheDocument();
  });

  test('bills: how many, as one button', () => {
    render(<BillFilesCell src="receipt" id={1} poId={1} count={2} />);
    expect(screen.getByRole('button', { name: /2 bills/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add bill/i })).toBeNull();
  });

  test('one bill reads singular', () => {
    render(<BillFilesCell src="entry" id={1} poId={1} count={1} readOnly />);
    expect(screen.getByRole('button', { name: /^1 bill$/i })).toBeInTheDocument();
  });

  test('read-only with no bill: a dash, nothing to press', () => {
    render(<BillFilesCell src="receipt" id={1} poId={1} count={0} readOnly />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
