// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Page from '../member-review/page';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const pending = (accountId: string, phoneMasked: string) => ({ accountId, phoneMasked, linkStatus: 'REVIEW_REQUIRED', createdAt: '2026-11-01T12:00:00Z' });
const queue = [pending(A, '2010****111'), pending(B, '2010****222')];
const candidate = (clientId: number, name: string, linkedElsewhere = false) => ({ clientId, name, visits: 2, hasLoyalty: true, linkedElsewhere });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const list = (items: unknown[]) => response({ ok: true, items });
const pick = (suffix: string) => fireEvent.click(screen.getByRole('radio', { name: 'مراجعة 2010****' + suffix }));
const approve = () => screen.getByRole('checkbox') as HTMLInputElement;
const submit = () => screen.getByRole('button', { name: 'اعتماد ربط المحفظة' }) as HTMLButtonElement;
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('CUT CLUB member review identity guard', () => {
  it('distinguishes queue failure from verified empty and permits retry', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ ok: false }, 503)).mockResolvedValueOnce(list([]));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByText(/تعذر تحميل قائمة العضويات/);
    expect(screen.queryByText('لا توجد حسابات معلّقة في القائمة الحالية.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'تحديث القائمة' }));
    await screen.findByText('لا توجد حسابات معلّقة في القائمة الحالية.');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('ignores an obsolete candidate result after selecting another account', async () => {
    const first = deferred(), second = deferred();
    const fetcher = vi.fn().mockResolvedValueOnce(list(queue)).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByRole('radio', { name: 'مراجعة 2010****111' });
    pick('111'); pick('222');
    expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
    await act(async () => { second.resolve(list([candidate(22, 'Current customer')])); });
    await act(async () => { first.resolve(list([candidate(11, 'Old customer')])); });
    expect(screen.getByText('Current customer')).toBeTruthy();
    expect(screen.queryByText('Old customer')).toBeNull();
    expect(submit().disabled).toBe(true);
  });

  it('does not expose manual entry or approval when candidate lookup fails', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(list(queue)).mockResolvedValueOnce(response({ ok: false }, 503))
      .mockResolvedValueOnce(list([candidate(11, 'Test customer')]));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByRole('radio', { name: 'مراجعة 2010****111' });
    pick('111');
    await screen.findByText(/تعذر التحقق من سجلات العملاء/);
    expect(screen.queryByRole('button', { name: 'إدخال رقم سجل العميل يدويًا' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'إعادة البحث' }));
    await screen.findByText('Test customer');
    expect(submit().disabled).toBe(true);
  });

  it('requires new approval on manual edits and blocks already-linked client IDs', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(list(queue)).mockResolvedValueOnce(list([candidate(11, 'Available'), candidate(22, 'Taken', true)])));
    render(<Page />);
    await screen.findByRole('radio', { name: 'مراجعة 2010****111' });
    pick('111');
    await screen.findByText('Available');
    fireEvent.click(screen.getByRole('radio', { name: /Available/ }));
    fireEvent.click(approve());
    expect(submit().disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'إدخال رقم سجل العميل يدويًا' }));
    const input = screen.getByRole('spinbutton');
    fireEvent.change(input, { target: { value: '11' } });
    expect(approve().checked).toBe(false);
    fireEvent.click(approve());
    fireEvent.change(input, { target: { value: '22' } });
    expect(approve().checked).toBe(false);
    expect(approve().disabled).toBe(true);
    expect(submit().disabled).toBe(true);
  });

  it('serializes linking, retains the exact existing payload and reloads after confirmed ACTIVE', async () => {
    const write = deferred();
    const fetcher = vi.fn().mockResolvedValueOnce(list(queue)).mockResolvedValueOnce(list([candidate(11, 'Available')]))
      .mockReturnValueOnce(write.promise).mockResolvedValueOnce(list([queue[1]]));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByRole('radio', { name: 'مراجعة 2010****111' });
    pick('111');
    await screen.findByText('Available');
    fireEvent.click(screen.getByRole('radio', { name: /Available/ }));
    fireEvent.click(approve());
    const button = submit();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ accountId: A, clientId: 11, proofType: 'IN_PERSON_ID', confirmedInPerson: true });
    expect((screen.getByRole('button', { name: 'تحديث القائمة' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { write.resolve(response({ ok: true, linkStatus: 'ACTIVE' })); });
    await screen.findByText('تم اعتماد الربط بعد التحقق من العميل.');
    expect(screen.queryByRole('radio', { name: 'مراجعة 2010****111' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('does not report success on unconfirmed result and forces re-review', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(list(queue)).mockResolvedValueOnce(list([candidate(11, 'Available')]))
      .mockResolvedValueOnce(response({ ok: true, linkStatus: 'UNLINKED' })).mockResolvedValueOnce(list(queue));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByRole('radio', { name: 'مراجعة 2010****111' });
    pick('111');
    await screen.findByText('Available');
    fireEvent.click(screen.getByRole('radio', { name: /Available/ }));
    fireEvent.click(approve());
    fireEvent.click(submit());
    await screen.findByText(/لم يتم تأكيد نتيجة الربط/);
    expect(screen.queryByText('تم اعتماد الربط بعد التحقق من العميل.')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});
