// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TreasuryUntypedInvoiceEvidence from '../TreasuryUntypedInvoiceEvidence';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('opens only on demand for the exact branch, business day, shift and cashier, and shows invoice evidence', async () => {
  const fetcher = vi.fn(async () => Response.json({
    branchId: 4, amount: 10.01, lines: [{
      invoiceId: 901, invoiceType: 'مبيعات', lineId: 501, productId: 101, productName: 'صنف تجريبي', amount: 10.01,
      recordedLineType: 'legacy', catalogType: null, categoryType: null,
    }],
  }));
  vi.stubGlobal('fetch', fetcher);
  render(<TreasuryUntypedInvoiceEvidence query="newDay=2026-12-21&shiftMoveId=7&userId=2" branchId={4} amount={10.01} />);
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'عرض فواتير البنود غير المصنفة' }));
  expect(await screen.findByText(/#901/)).toBeTruthy();
  expect(screen.getByText(/legacy/)).toBeTruthy();
  expect(screen.getByText(/صنف تجريبي/)).toBeTruthy();
  expect(fetcher).toHaveBeenCalledWith(
    '/api/treasury/daily-summary?newDay=2026-12-21&shiftMoveId=7&userId=2&includeUntypedInvoiceEvidence=1&expectedBranchId=4',
    expect.objectContaining({ cache: 'no-store' }),
  );
});

it('does not show invoice IDs when the card amount no longer matches', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    branchId: 4, amount: 10.02, lines: [{ invoiceId: 901 }],
  })));
  render(<TreasuryUntypedInvoiceEvidence query="newDay=2026-12-21" branchId={4} amount={10.01} />);
  fireEvent.click(screen.getByRole('button', { name: 'عرض فواتير البنود غير المصنفة' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText(/#901/)).toBeNull();
});
