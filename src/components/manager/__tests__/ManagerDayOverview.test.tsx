// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ManagerDayOverview from '../ManagerDayOverview';

const props = {
  workDate: '2026-12-06', scopeLabel: 'كل الفروع',
  current: true, loading: false, error: '', dirtyCount: 0,
  reviewCount: 3, saving: false, blocked: false,
};
const count = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('manager daily readiness', () => {
  it('shows current review counts and links to existing sections without fetching', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    render(<ManagerDayOverview {...props} />);
    expect(screen.getByRole('status').textContent).toContain('يمكن مراجعة وتأكيد القفل');
    expect(count('صفوف تحتاج مراجعة الحضور')).toBe('3');
    expect(count('صفوف بتعديلات غير محفوظة')).toBe('0');
    expect(screen.getByRole('link', { name: 'مراجعة الحضور' }).getAttribute('href')).toBe('#manager-attendance-review');
    expect(screen.getByRole('link', { name: 'مراجعة القفل' }).getAttribute('href')).toBe('#manager-day-close');
    expect(screen.getByText(/القفل التلقائي يشمل جميع الفروع النشطة/)).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('hides previous counts while loading or after a failed selection', () => {
    const view = render(<ManagerDayOverview {...props} />);
    view.rerender(<ManagerDayOverview {...props} workDate="2026-12-07" current={false} loading blocked />);
    expect(screen.getByRole('status').textContent).toContain('جاري تحميل الحضور');
    expect(count('صفوف تحتاج مراجعة الحضور')).toBe('—');
    expect(count('صفوف بتعديلات غير محفوظة')).toBe('—');
    view.rerender(<ManagerDayOverview {...props} workDate="2026-12-07" current={false} error="Network error" blocked />);
    expect(screen.getByRole('status').textContent).toContain('راجع الخطأ قبل القفل');
    expect(count('صفوف تحتاج مراجعة الحضور')).toBe('—');
  });

  it('explains unsaved changes and saving without claiming that closing succeeded', () => {
    const view = render(<ManagerDayOverview {...props} scopeLabel="جليم" dirtyCount={2} blocked />);
    expect(screen.getByRole('status').textContent).toContain('احفظ التعديلات أولًا');
    expect(count('صفوف بتعديلات غير محفوظة')).toBe('2');
    expect(screen.getByText(/2026-12-06/)).toBeTruthy();
    expect(screen.getByText(/جليم/)).toBeTruthy();
    view.rerender(<ManagerDayOverview {...props} dirtyCount={2} saving blocked />);
    expect(screen.getByRole('status').textContent).toContain('جاري حفظ أو تحديث الحضور');
    expect(screen.queryByText('تم القفل')).toBeNull();
  });

  it('distinguishes an actual zero count from missing data', () => {
    const view = render(<ManagerDayOverview {...props} reviewCount={0} />);
    expect(count('صفوف تحتاج مراجعة الحضور')).toBe('0');
    view.rerender(<ManagerDayOverview {...props} reviewCount={0} current={false} blocked />);
    expect(count('صفوف تحتاج مراجعة الحضور')).toBe('—');
    expect(screen.getByRole('status').textContent).toContain('الحضور غير محمل لهذا الاختيار');
  });
});
