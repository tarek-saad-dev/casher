// @vitest-environment happy-dom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ManagerDailyClose from '../ManagerDailyClose';

const workDate = '2026-10-22';
const successfulResponse = () => ({ ok: true, json: async () => ({ ok: true, workDate, dryRun: false }) });
const review = () => fireEvent.click(screen.getByRole('button', { name: 'مراجعة وقفل اليوم' }));
const confirm = () => fireEvent.click(screen.getByRole('button', { name: 'تأكيد قفل يوم العمل' }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('manager daily close', () => {
  it('blocks closing with unsaved attendance', () => {
    render(<ManagerDailyClose workDate={workDate} blocked onClosed={async () => {}} />);
    expect((screen.getByRole('button', { name: 'مراجعة وقفل اليوم' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('uses the reviewed work date and suppresses WhatsApp, then refreshes attendance', async () => {
    const fetcher = vi.fn().mockResolvedValue(successfulResponse());
    vi.stubGlobal('fetch', fetcher);
    const refreshed = vi.fn(async () => {});
    render(<ManagerDailyClose workDate={workDate} blocked={false} onClosed={refreshed} />);
    review();
    expect(screen.getByText('كل الفروع النشطة في المنشأة')).toBeTruthy();
    expect(screen.getByText('لن تُرسل رسائل واتساب')).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
    confirm();
    await screen.findByText('تم تنفيذ قفل اليوم 2026-10-22 بنجاح');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ workDate, dryRun: false, skipWhatsApp: true });
    expect(refreshed).toHaveBeenCalledTimes(1);
    await waitFor(() => expect((screen.getByRole('button', { name: 'تم القفل' }) as HTMLButtonElement).disabled).toBe(true));
  });

  it('does not report success for partial failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({ ok: false, errors: ['تعذر حساب اليوميات'] }) }));
    const finished = vi.fn();
    const refreshed = vi.fn(async () => {});
    render(<ManagerDailyClose workDate={workDate} blocked={false} onClosed={refreshed} onAttemptFinished={finished} />);
    review();
    confirm();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('تعذر حساب اليوميات'));
    expect(screen.queryByText(/بنجاح/)).toBeNull();
    expect(finished).toHaveBeenCalledTimes(1);
    expect(refreshed).not.toHaveBeenCalled();
  });

  it('cancels review without a request and rechecks blockers before confirmation', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const onClosed = vi.fn(async () => {});
    const view = render(<ManagerDailyClose workDate={workDate} blocked={false} onClosed={onClosed} />);
    review();
    fireEvent.click(screen.getByRole('button', { name: 'إلغاء المراجعة' }));
    expect(screen.queryByRole('button', { name: 'تأكيد قفل يوم العمل' })).toBeNull();
    review();
    view.rerender(<ManagerDailyClose workDate={workDate} blocked onClosed={onClosed} />);
    expect((screen.getByRole('button', { name: 'تأكيد قفل يوم العمل' }) as HTMLButtonElement).disabled).toBe(true);
    confirm();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('requires a new review when the work date changes and blocks invalid dates', () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const onClosed = vi.fn(async () => {});
    const view = render(<ManagerDailyClose workDate={workDate} blocked={false} onClosed={onClosed} />);
    review();
    view.rerender(<ManagerDailyClose workDate="2026-10-23" blocked={false} onClosed={onClosed} />);
    expect(screen.queryByRole('button', { name: 'تأكيد قفل يوم العمل' })).toBeNull();
    view.rerender(<ManagerDailyClose workDate="2026-02-30" blocked={false} onClosed={onClosed} />);
    expect((screen.getByRole('button', { name: 'مراجعة وقفل اليوم' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('اختر تاريخ يوم عمل صالح');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a success response for a different day or a dry run', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, workDate: '2026-10-21', dryRun: false }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, workDate, dryRun: true }) });
    const onClosed = vi.fn(async () => {});
    vi.stubGlobal('fetch', fetcher);
    render(<ManagerDailyClose workDate={workDate} blocked={false} onClosed={onClosed} />);
    review();
    confirm();
    await screen.findByText(/تعذر تأكيد نتيجة قفل يوم العمل المحدد/);
    expect(screen.queryByText(/بنجاح/)).toBeNull();
    review();
    confirm();
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await screen.findByText(/تعذر تأكيد نتيجة قفل يوم العمل المحدد/);
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('keeps confirmed success when refreshing fails and retries only attendance refresh', async () => {
    const fetcher = vi.fn().mockResolvedValue(successfulResponse());
    const refreshed = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
    const finished = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    render(<ManagerDailyClose workDate={workDate} blocked={false} onClosed={refreshed} onAttemptFinished={finished} />);
    review();
    confirm();
    await screen.findByText(/تم تأكيد القفل، لكن تعذر تحديث شاشة الحضور/);
    expect(screen.getByText('تم تنفيذ قفل اليوم 2026-10-22 بنجاح')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة تحديث الحضور فقط' }));
    await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(2));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not submit twice if the confirmation is clicked repeatedly', async () => {
    let resolve!: (value: ReturnType<typeof successfulResponse>) => void;
    const fetcher = vi.fn(() => new Promise(done => { resolve = done; }));
    vi.stubGlobal('fetch', fetcher);
    render(<ManagerDailyClose workDate={workDate} blocked={false} onClosed={async () => {}} />);
    review();
    const button = screen.getByRole('button', { name: 'تأكيد قفل يوم العمل' });
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(successfulResponse()); });
    await screen.findByText('تم تنفيذ قفل اليوم 2026-10-22 بنجاح');
  });
});
