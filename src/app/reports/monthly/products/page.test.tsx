// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProductsReportPage from './page';

const state = vi.hoisted(() => ({ branchId: 4, branchName: 'جليم' }));
vi.mock('@/hooks/useSession', () => ({ useSession: () => ({ viewBranch: state, loading: false }) }));
vi.mock('next/link', () => ({ default: ({ href, children }: React.ComponentProps<'a'>) => <a href={href}>{children}</a> }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  state.branchId = 4;
  state.branchName = 'جليم';
});

describe('monthly product report page', () => {
  it('loads the selected branch; changing branches clears old figures while the new branch is loading', async () => {
    let finishNew: (value: Response) => void = () => { throw Error('not started'); };
    const reply = (branchId: number, invoiceId: number) => Response.json({
      branchId, branchName: state.branchName, page: 1, pageSize: 50, total: 250, invoiceCount: 1,
      invoices: [{ invoiceId, invoiceDate: '2026-12-20', amount: 250 }],
    });
    const fetcher = vi.fn((input: string) => {
      const params = new URL(input, 'http://localhost').searchParams;
      if (params.get('expectedBranchId') === '4') return Promise.resolve(reply(4, 901));
      return new Promise<Response>(resolve => { finishNew = resolve; });
    });
    vi.stubGlobal('fetch', fetcher);
    const { rerender } = render(<ProductsReportPage />);
    await screen.findByText('901');
    state.branchId = 5;
    state.branchName = 'كامب شيزار';
    rerender(<ProductsReportPage />);
    expect(screen.queryByText('901')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('جاري تحميل');
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    finishNew(reply(5, 902));
    await screen.findByText('902');
    expect(screen.getByText(/في فرع كامب شيزار/)).not.toBeNull();
    expect(screen.queryByText('901')).toBeNull();
  });

  it('shows scoped quantity ranking without inventing a seller, purchase cost, payable or profit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      branchId: 4, page: 1, pageSize: 50, invoiceCount: 1, total: 250,
      invoices: [{ invoiceId: 311, invoiceDate: '2026-12-20', amount: 250 }],
      dashboard: {
        quantities: { status: 'verified', units: 2.5, ranking: [{ productId: 81, productName: 'شامبو', units: 2.5 }] },
        target: { status: 'unavailable' },
      },
    })));
    render(<ProductsReportPage />);
    await screen.findByText('شامبو');
    expect(screen.getByText(/إجمالي الوحدات المباعة/).textContent).toContain((2.5).toLocaleString('ar-EG-u-nu-latn'));
    for (const label of ['البائع المثبت', 'تارجت البائع (20%)', 'المدفوع المثبت', 'المتبقي',
      'تكلفة الشراء وقت البيع', 'صافي ربح المنتجات']) {
      expect(screen.getByText(label).nextElementSibling?.textContent).toBe('غير متاح');
    }
    expect(screen.getByText('311')).not.toBeNull();
  });

  it('resets to the first page on a month change', async () => {
    const fetcher = vi.fn(async (input: string) => {
      const p = new URL(input, 'http://localhost').searchParams;
      return Response.json({ branchId: 4, page: Number(p.get('page')), pageSize: 50, total: 1000,
        invoiceCount: 51, invoices: [{ invoiceId: 1201, invoiceDate: '2026-12-01', amount: 100 }] });
    });
    vi.stubGlobal('fetch', fetcher);
    render(<ProductsReportPage />);
    await screen.findByText('1201');
    fireEvent.click(screen.getByRole('button', { name: 'التالي' }));
    await screen.findByText('1201');
    fireEvent.change(screen.getByLabelText('شهر التقرير'), { target: { value: '2027-01' } });
    await waitFor(() => expect(fetcher.mock.calls.at(-1)?.[0]).toContain('year=2027&month=01&page=1'));
  });
});

it('labels verified earnings as partial and preserves unknown outstanding and profit', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    branchId: 4, page: 1, pageSize: 50, invoiceCount: 2, total: 500, invoices: [],
    dashboard: { quantities: { status: 'unavailable' }, target: {
      status: 'verified', verifiedInvoiceCount: 1, completeEarnedCoverage: false, earnedMinor: 5000,
      sellers: [{ sellerName: 'بائع تجريبي', earnedMinor: 5000 }], paid: { status: 'review' },
    } },
  })));
  render(<ProductsReportPage />);
  await screen.findByText('بائع تجريبي');
  expect(screen.getByText(/إجمالي التارجت للشهر غير متاح/)).not.toBeNull();
  expect(screen.getByText(/تخصيصات الصرف محتاجة مراجعة/)).not.toBeNull();
  expect(screen.getByText('المتبقي').nextElementSibling?.textContent).toBe('غير متاح');
  expect(screen.getByText('صافي ربح المنتجات').nextElementSibling?.textContent).toBe('غير متاح');
});
