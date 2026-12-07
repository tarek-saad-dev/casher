// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Page from '../member-support/page';

const id = '11111111-1111-4111-8111-111111111111';
const account = { accountId: id, phoneMasked: '2010****111', linkStatus: 'ACTIVE', legacyClientId: 11,
  clientName: 'Test customer', linkApprovedAt: '2026-11-01T10:00:00Z', linkApprovedBy: 7,
  createdAt: '2026-11-01T09:00:00Z', liveSessions: 2 };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const found = (value: unknown = account) => response({ ok: true, account: value });
const phone = () => screen.getByLabelText('رقم الموبايل الموثق') as HTMLInputElement;
const search = (value = '01000000111') => {
  fireEvent.change(phone(), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
};
const reason = () => screen.getByPlaceholderText('مثال: العميل فقد موبايله');
const enterReason = () => fireEvent.change(reason(), { target: { value: '  Lost phone  ' } });
const revoke = () => screen.getByRole('button', { name: 'خروج من كل الأجهزة' }) as HTMLButtonElement;
const confirm = () => screen.getByRole('button', { name: 'تأكيد الإجراء' });
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('CUT CLUB member support reviewed actions', () => {
  it('clears previous account, reason and confirmation when the phone changes', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(found()).mockResolvedValueOnce(found(null));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    search();
    await screen.findByText('Test customer #11');
    enterReason();
    fireEvent.click(revoke());
    expect(screen.getByText('تأكيد خروج العميل من كل الأجهزة')).toBeTruthy();
    fireEvent.change(phone(), { target: { value: '01000000222' } });
    expect(screen.queryByText('Test customer #11')).toBeNull();
    expect(screen.queryByRole('button', { name: 'تأكيد الإجراء' })).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    await screen.findByText('لا توجد عضوية CUT CLUB مسجلة بهذا الرقم.');
  });

  it('distinguishes failed or invalid lookup from a confirmed missing account', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ code: 'INVALID_PHONE' }, 400))
      .mockResolvedValueOnce(found({ ...account, liveSessions: -1 })).mockResolvedValueOnce(found(null));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    search();
    await screen.findByText('رقم الموبايل غير صحيح.');
    expect(screen.queryByText('لا توجد عضوية CUT CLUB مسجلة بهذا الرقم.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    await screen.findByText(/تعذر التحقق من العضوية/);
    expect(screen.queryByRole('button', { name: 'خروج من كل الأجهزة' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    await screen.findByText('لا توجد عضوية CUT CLUB مسجلة بهذا الرقم.');
  });

  it('requires confirmation for revoke, prevents duplicate writes and preserves the success notice after refreshing', async () => {
    const write = deferred();
    const fetcher = vi.fn().mockResolvedValueOnce(found()).mockReturnValueOnce(write.promise)
      .mockResolvedValueOnce(found({ ...account, liveSessions: 0 }));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    search();
    await screen.findByText('Test customer #11');
    expect(revoke().disabled).toBe(true);
    enterReason();
    fireEvent.click(revoke());
    expect(fetcher).toHaveBeenCalledTimes(1);
    const button = confirm();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(phone().disabled).toBe(true);
    expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ accountId: id, action: 'REVOKE_SESSIONS', reason: 'Lost phone' });
    await act(async () => { write.resolve(response({ ok: true, action: 'REVOKE_SESSIONS', revokedSessions: 2, linkStatus: 'ACTIVE' })); });
    await screen.findByText(/تم إلغاء 2 جلسة/);
    expect(fetcher.mock.calls[2][0]).toBe(fetcher.mock.calls[0][0]);
    expect(revoke().disabled).toBe(true);
  });

  it('keeps confirmed unlink separate from refresh failure and blocks more actions', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(found())
      .mockResolvedValueOnce(response({ ok: true, action: 'UNLINK', revokedSessions: 2, linkStatus: 'REVIEW_REQUIRED' }))
      .mockResolvedValueOnce(response({ ok: false }, 503));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    search();
    await screen.findByText('Test customer #11');
    enterReason();
    fireEvent.click(screen.getByRole('button', { name: 'فك ربط المحفظة' }));
    expect(screen.getByText('تأكيد فك ربط المحفظة')).toBeTruthy();
    fireEvent.click(confirm());
    await screen.findByText(/تم تأكيد الإجراء، لكن تعذر تحديث/);
    expect(screen.getByText(/تم فك الربط وإلغاء 2 جلسة/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'فك ربط المحفظة' })).toBeNull();
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ accountId: id, action: 'UNLINK', reason: 'Lost phone' });
  });

  it('does not report success or retry automatically when mutation response is inconsistent', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(found())
      .mockResolvedValueOnce(response({ ok: true, action: 'UNLINK', revokedSessions: 2, linkStatus: 'REVIEW_REQUIRED' }));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    search();
    await screen.findByText('Test customer #11');
    enterReason();
    fireEvent.click(revoke());
    fireEvent.click(confirm());
    await screen.findByText(/نتيجة الإجراء غير مؤكدة/);
    expect(screen.queryByText(/تم إلغاء 2 جلسة/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'خروج من كل الأجهزة' })).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
