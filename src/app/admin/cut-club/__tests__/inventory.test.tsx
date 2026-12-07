// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Page from '../inventory/page';

const session = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/hooks/useSession', () => ({ useSession: session.read }));
const user = { UserID: 7, TenantId: 'test-a', MembershipId: 'member-a', ActiveBranchID: 1 };
const item = { inventoryId: 1, clientId: 7, clientName: 'Test customer', clientPhone: '', itemNameAr: 'Reward A',
  itemNameEn: null, voucherCode: 'TEST-VOUCHER', purchaseDate: '2026-11-01T12:00:00Z', expiryDate: null,
  status: 'ACTIVE', usedAt: null, priceCoins: 10, notes: null };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const page = (items: unknown[], p = 1, hasMore = false) => response({ ok: true, items, pagination: { page: p, pageSize: 50, hasMore } });
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => { vi.clearAllMocks(); session.read.mockReturnValue({ user, isAuthenticated: true, loading: false }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe('CUT CLUB inventory view', () => {
  it('distinguishes failed or malformed results from a verified empty page', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({}, 503))
      .mockResolvedValueOnce(page([], 2)).mockResolvedValueOnce(page([]));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByRole('alert');
    expect(screen.queryByText('لا توجد عناصر في هذه الصفحة.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    await screen.findByText('لا توجد عناصر في هذه الصفحة.');
  });

  it('sends applied search and status to the server, retains filters when paging and clears both', async () => {
    const batch = Array.from({ length: 50 }, (_, i) => ({ ...item, inventoryId: i + 1 }));
    const fetcher = vi.fn().mockResolvedValueOnce(page([])).mockResolvedValueOnce(page(batch, 1, true))
      .mockResolvedValueOnce(page([], 2)).mockResolvedValueOnce(page([]));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByText('لا توجد عناصر في هذه الصفحة.');
    fireEvent.change(screen.getByLabelText('بحث في المخزون'), { target: { value: 'test' } });
    fireEvent.change(screen.getByLabelText('الحالة المسجلة'), { target: { value: 'ACTIVE' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    await screen.findByRole('button', { name: 'التالي' });
    expect(fetcher.mock.calls[1][0]).toBe('/api/admin/store/inventory?page=1&search=test&status=ACTIVE');
    fireEvent.click(screen.getByRole('button', { name: 'التالي' }));
    await screen.findByText('لا توجد نتائج مطابقة للفلاتر في هذه الصفحة.');
    expect(fetcher.mock.calls[2][0]).toBe('/api/admin/store/inventory?page=2&search=test&status=ACTIVE');
    fireEvent.click(screen.getByRole('button', { name: 'مسح الفلاتر' }));
    await screen.findByText('لا توجد عناصر في هذه الصفحة.');
    expect(fetcher.mock.calls[3][0]).toBe('/api/admin/store/inventory?page=1');
  });

  it('ignores stale reads after session scope changes and only shows real read-only details', async () => {
    const old = deferred(), next = deferred();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    vi.stubGlobal('fetch', fetcher);
    const view = render(<Page />);
    session.read.mockReturnValue({ user: { ...user, TenantId: 'test-b', MembershipId: 'member-b' }, isAuthenticated: true, loading: false });
    view.rerender(<Page />);
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { next.resolve(page([{ ...item, itemNameAr: 'Current reward', status: 'constructor' }])); });
    await act(async () => { old.resolve(page([item])); });
    expect(screen.getByText('Current reward')).toBeTruthy();
    expect(screen.getByText('حالة غير معروفة')).toBeTruthy();
    expect(screen.queryByText('Reward A')).toBeNull();
    expect(screen.getByText('عرض التفاصيل')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /إلغاء القسيمة|استخدام القسيمة/ })).toBeNull();
    expect(fetcher.mock.calls.every(([, options]) => !options.method || options.method === 'GET')).toBe(true);
  });
});
