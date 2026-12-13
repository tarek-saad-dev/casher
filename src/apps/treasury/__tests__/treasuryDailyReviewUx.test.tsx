// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TreasuryMovementsTable from '@/components/treasury/TreasuryMovementsTable';
import PaymentMethodBreakdownTable from '@/components/treasury/PaymentMethodBreakdownTable';
import type { TreasuryMovement, PaymentMethodBreakdown } from '@/lib/types/treasury';

afterEach(cleanup);

const movement: TreasuryMovement = {
  id: 1, invId: 100, invType: 'مبيعات', invDate: '2026-12-06', invTime: '12:00',
  paymentMethodId: 1, paymentMethodName: 'كاش', inOut: 'in', amount: 120.5,
  shiftMoveId: 1, shiftName: null, userId: 1, userName: 'Test cashier', notes: 'Test note',
};

describe('treasury daily review UX', () => {
  it('labels local search, distinguishes no matches, and restores the current page on clearing', () => {
    const onPageChange = vi.fn();
    render(<TreasuryMovementsTable movements={[movement]} pagination={{ page: 8, pageSize: 20, total: 200, totalPages: 10 }} onPageChange={onPageChange} />);
    expect(screen.getByText('البحث هنا في حركات الصفحة الحالية فقط.')).toBeTruthy();
    const search = screen.getByRole('textbox', { name: 'بحث في الصفحة الحالية' });
    fireEvent.change(search, { target: { value: 'no-match' } });
    expect(screen.getAllByText('لا توجد حركات مطابقة في الصفحة الحالية').length).toBeGreaterThan(0);
    expect(screen.queryByText('Test cashier')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'مسح البحث' }));
    expect(screen.getAllByText('Test cashier').length).toBeGreaterThan(0);
    expect(onPageChange).not.toHaveBeenCalled();
  });

  it('keeps the active page visible past page five and preserves pagination callbacks', () => {
    const onPageChange = vi.fn();
    render(<TreasuryMovementsTable movements={[movement]} pagination={{ page: 8, pageSize: 20, total: 200, totalPages: 10 }} onPageChange={onPageChange} />);
    expect(screen.getByRole('button', { name: 'صفحة 8' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: 'صفحة 10' }));
    expect(onPageChange).toHaveBeenLastCalledWith(10);
    fireEvent.click(screen.getByRole('button', { name: 'الصفحة السابقة' }));
    expect(onPageChange).toHaveBeenLastCalledWith(7);
    fireEvent.click(screen.getByRole('button', { name: 'الصفحة التالية' }));
    expect(onPageChange).toHaveBeenLastCalledWith(9);
  });

  it('labels the server-supplied net and preserves payment method detail selection', () => {
    const payment: PaymentMethodBreakdown = {
      paymentMethodId: 1, paymentMethodKey: '1', paymentMethodName: 'كاش',
      inflow: 150, outflow: 30, net: 120, transactionCount: 2,
      percentageOfTotal: 80, salesInflow: 100, incomeInflow: 50,
    };
    const onViewDetails = vi.fn();
    render(<PaymentMethodBreakdownTable paymentMethods={[payment]} onViewDetails={onViewDetails} />);
    expect(screen.getByText('صافي طريقة الدفع')).toBeTruthy();
    const formatted = new Intl.NumberFormat('ar-EG', { style: 'decimal', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(payment.net) + ' ج.م';
    expect(screen.getByText(formatted)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'عرض التفاصيل' }));
    expect(onViewDetails).toHaveBeenCalledWith('1', 'كاش');
  });
});
