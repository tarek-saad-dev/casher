// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BranchReview } from '../DeductionOffsetReviewView';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('shows inherited scope and switches from business day to date range with explicit retention only', async () => {
  const fetcher = vi.fn(async (url: string) => Response.json({
    branchId: 7, reviewAmount: url.includes('newDay=') ? 120 : 50, reviewCount: 1,
    uniqueCandidateCount: 0, ambiguousCount: 0, withoutCandidateCount: 1,
  }));
  vi.stubGlobal('fetch', fetcher);
  render(<BranchReview branchId={7} branchName="فرع تجريبي" query="newDay=2026-12-21&shiftMoveId=4&userId=8" />);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  const first = new URL(fetcher.mock.calls[0][0], 'https://example.com').searchParams;
  expect(first.get('newDay')).toBe('2026-12-21');
  expect(first.get('dateFrom')).toBeNull();
  expect(first.get('dateTo')).toBeNull();
  expect(first.get('shiftMoveId')).toBe('4');
  expect(first.get('userId')).toBe('8');
  expect(screen.getByText(/يوم العمل الحالي/)).toBeTruthy();
  expect(screen.getByText(/فلتر الوردية الحالي/)).toBeTruthy();
  expect(screen.getByText(/فلتر الكاشير الحالي/)).toBeTruthy();

  fireEvent.change(screen.getByLabelText('من'), { target: { value: '2026-12-01' } });
  fireEvent.change(screen.getByLabelText('إلى'), { target: { value: '2026-12-10' } });
  fireEvent.click(screen.getByLabelText('احتفظ بالوردية'));
  fireEvent.click(screen.getByRole('button', { name: 'عرض الفترة' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  const next = new URL(fetcher.mock.calls[1][0], 'https://example.com').searchParams;
  expect(next.get('newDay')).toBeNull();
  expect(next.get('dateFrom')).toBe('2026-12-01');
  expect(next.get('dateTo')).toBe('2026-12-10');
  expect(next.get('shiftMoveId')).toBe('4');
  expect(next.get('userId')).toBeNull();
  expect(screen.queryByText(/فلتر الكاشير الحالي/)).toBeNull();
});
