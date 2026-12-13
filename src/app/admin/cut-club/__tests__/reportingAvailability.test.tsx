// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AnalyticsPage from '../analytics/page';
import TransactionsPage from '../transactions/page';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('CUT CLUB admin reporting availability', () => {
  it('does not present sample analytics or fabricated growth as live performance', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const { container } = render(<AnalyticsPage />);
    expect(screen.getByRole('heading', { name: 'التحليلات الفعلية غير متاحة حاليًا' })).toBeTruthy();
    expect(screen.getAllByText('غير متاح')).toHaveLength(3);
    expect(container.textContent).not.toMatch(/125840|125,840|12\.5%|VIP.*8\.2%/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not show sample customers, invoice references or fake pagination', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const { container } = render(<TransactionsPage />);
    expect(screen.getByRole('heading', { name: 'سجل المعاملات الفعلي غير متاح حاليًا' })).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(container.textContent).not.toMatch(/5678|أحمد محمد علي|محمد حسن/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('retains a safe route back to the existing administration home', () => {
    for (const Page of [AnalyticsPage, TransactionsPage]) {
      const view = render(<Page />);
      expect(screen.getByRole('link', { name: 'العودة إلى CUT CLUB' }).getAttribute('href')).toBe('/admin/cut-club');
      view.unmount();
    }
  });
});
