// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import CutClubOverviewPage from '../page';

const session = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/hooks/useSession', () => ({ useSession: session.read }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a> }));
const user = { UserID: 7, TenantId: 'synthetic-a', MembershipId: 'membership-a', ActiveBranchID: 1 };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const stats = (totalItems = 8) => ({
  totalItems, activeItems: 5, inactiveItems: 3, featuredItems: 2,
  outOfStockItems: 1, totalCategories: 2, activeCategories: 2, totalPurchases: 12, totalInventoryItems: 4,
});
const ok = (items = 8) => response({ ok: true, stats: stats(items) });
const refresh = () => fireEvent.click(screen.getByRole('button', { name: 'تحديث الإحصائيات' }));
const metric = () => screen.getByText('إجمالي عناصر المتجر').closest('div')?.parentElement?.querySelector('dd')?.textContent;
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => { vi.clearAllMocks(); session.read.mockReturnValue({ user, isAuthenticated: true, loading: false }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('CUT CLUB administration overview', () => {
  it('keeps all existing administration destinations available while statistics load or fail', async () => {
    const pending = deferred();
    const fetcher = vi.fn().mockReturnValueOnce(pending.promise);
    vi.stubGlobal('fetch', fetcher);
    render(<CutClubOverviewPage />);
    expect(screen.getByRole('status').textContent).toContain('جاري تحميل');
    for (const path of ['store', 'inventory', 'mystery-boxes', 'settings']) {
      expect(screen.getAllByRole('link').some(link => link.getAttribute('href') === '/admin/cut-club/' + path)).toBe(true);
    }
    await act(async () => { pending.resolve(response({ ok: false }, 503)); });
    await screen.findByRole('alert');
    expect(screen.queryByText('إجمالي عناصر المتجر')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(4);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('distinguishes validated zero totals from missing or malformed data and retries the same endpoint', async () => {
    const zeros = Object.fromEntries(Object.keys(stats()).map(key => [key, 0]));
    const fetcher = vi.fn().mockResolvedValueOnce(response({ ok: true, stats: { totalItems: 0 } }))
      .mockResolvedValueOnce(response({ ok: true, stats: zeros }));
    vi.stubGlobal('fetch', fetcher);
    render(<CutClubOverviewPage />);
    await screen.findByRole('alert');
    expect(screen.queryByText('إجمالي عناصر المتجر')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    await screen.findByText('إجمالي عناصر المتجر');
    expect(metric()).toBe(new Intl.NumberFormat('ar-EG').format(0));
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/admin/store/stats', '/api/admin/store/stats']);
  });

  it('clears old numbers on refresh, keeps navigation available and never shows a stale response after changing session', async () => {
    const old = deferred(), next = deferred();
    const fetcher = vi.fn().mockResolvedValueOnce(ok()).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    vi.stubGlobal('fetch', fetcher);
    const view = render(<CutClubOverviewPage />);
    await screen.findByText('إجمالي عناصر المتجر');
    refresh();
    expect(screen.queryByText('إجمالي عناصر المتجر')).toBeNull();
    session.read.mockReturnValue({ user: { ...user, TenantId: 'synthetic-b', MembershipId: 'membership-b' }, isAuthenticated: true, loading: false });
    view.rerender(<CutClubOverviewPage />);
    expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
    await act(async () => { next.resolve(ok(14)); });
    await act(async () => { old.resolve(ok(999)); });
    expect(metric()).toBe(new Intl.NumberFormat('ar-EG').format(14));
    expect(fetcher.mock.calls[2][1].cache).toBe('no-store');
  });

  it('does not request or display store statistics when there is no authenticated session', async () => {
    session.read.mockReturnValue({ user: null, isAuthenticated: false, loading: false });
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    render(<CutClubOverviewPage />);
    expect(screen.getByText('جلسة الإدارة غير متاحة.')).toBeTruthy();
    expect(screen.queryByText('إجمالي عناصر المتجر')).toBeNull();
    expect((screen.getByRole('button', { name: 'تحديث الإحصائيات' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
