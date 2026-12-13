// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RecentInvoiceCard from '@/components/pos/recent-invoices/RecentInvoiceCard';
import type { RecentInvoiceItem } from '@/lib/recentInvoices.types';

function sale(id: number): RecentInvoiceItem {
  return {
    InvID: id, InvNo: id, InvDate: '2026-12-06', InvTime: '12:00',
    TotalPrice: 100, PaidAmount: 75, RemainingAmount: 25, Discount: 0,
    PaymentMethodID: 1, PaymentMethodName: 'Cash', IsSplitPayment: false,
    ClientID: null, ClientName: null, Phone: null,
    EmpID: null, EmpName: null, EmployeeNames: null, ServiceCount: 1, ServicesSummary: null,
  };
}
function response(id: number, name: string) {
  return new Response(JSON.stringify({
    invID: id,
    items: [{ ProID: 1, ProName: name, EmpID: 1, EmpName: 'Barber', SPrice: 100, Qty: 1, Bonus: 0 }],
  }), { status: 200 });
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('saved invoice review', () => {
  it('shows paid and remaining values and distinguishes an HTTP error from empty details', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockResolvedValueOnce(response(1, 'Verified service'));
    vi.stubGlobal('fetch', fetchMock);
    render(<RecentInvoiceCard sale={sale(1)} />);
    expect(screen.getByText('المدفوع')).toBeTruthy();
    expect(screen.getByText('المتبقي')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'عرض التفاصيل' }));
    await screen.findByText('تعذر تحميل تفاصيل الفاتورة.');
    expect(screen.queryByText('لا توجد تفاصيل خدمات لهذه الفاتورة.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /إعادة المحاولة/ }));
    await screen.findByText('Verified service');
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء التفاصيل' }));
    fireEvent.click(screen.getByRole('button', { name: 'عرض التفاصيل' }));
    expect(screen.getByText('Verified service')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts on collapse and ignores a late response', async () => {
    const first = deferred();
    const second = deferred();
    const fetchMock = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.stubGlobal('fetch', fetchMock);
    render(<RecentInvoiceCard sale={sale(2)} />);
    fireEvent.click(screen.getByRole('button', { name: 'عرض التفاصيل' }));
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء التفاصيل' }));
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'عرض التفاصيل' }));
    await act(async () => { second.resolve(response(2, 'Current service')); });
    await act(async () => { first.resolve(response(2, 'Old service')); });
    expect(screen.getByText('Current service')).toBeTruthy();
    expect(screen.queryByText('Old service')).toBeNull();
  });

  it('rejects details belonging to a different invoice', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(99, 'Wrong service')));
    render(<RecentInvoiceCard sale={sale(3)} />);
    fireEvent.click(screen.getByRole('button', { name: 'عرض التفاصيل' }));
    await screen.findByText('تعذر تحميل تفاصيل الفاتورة.');
    expect(screen.queryByText('Wrong service')).toBeNull();
  });
});
