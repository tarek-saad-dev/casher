// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PrintInvoiceModal from '@/components/pos/PrintInvoiceModal';

const printer = vi.hoisted(() => ({ send: vi.fn(), fallback: vi.fn() }));
vi.mock('@/lib/localPrintClient', () => ({
  createPrintRequestId: (id: string) => id,
  printHtmlViaLocalService: printer.send,
  openBrowserPrintFallback: printer.fallback,
}));
vi.mock('@/components/printing/LocalPrintConnectionHelp', () => ({
  default: () => null,
  isLocalAgentConnectionError: () => false,
}));
vi.mock('@/components/printing/MissingChromeRepairPrompt', () => ({ default: () => null }));
vi.mock('@/lib/tenant/tenantBrandClient', () => ({
  usePrintBrand: () => ({ title: 'Test salon', wordmark: 'TEST' }),
  getPrintBrandHtml: () => ({ title: 'Test salon', wordmark: 'TEST' }),
}));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <>{children}</> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}));

function invoice(id: number) {
  return {
    invID: id, invDate: '2026-12-06', invTime: '12:00',
    customerName: 'Customer ' + id, customerPhone: null,
    SubTotal: 100, Dis: 0, DisVal: 0, GrandTotal: 100,
    PayCash: 100, PayVisa: 0, PaymentMethodID: 1, TotalBonus: 0, items: [],
  };
}
function response(id: number) {
  return new Response(JSON.stringify(invoice(id)), { status: 200 });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const close = () => {};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  printer.send.mockReset();
  printer.fallback.mockReset();
});

describe('invoice print selection safety', () => {
  it('never exposes a previous invoice while loading another or after a late response', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const third = deferred<Response>();
    const fetchMock = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);
    vi.stubGlobal('fetch', fetchMock);
    const view = render(<PrintInvoiceModal open invID={1} onClose={close} />);
    await act(async () => { first.resolve(response(1)); });
    expect(screen.getByTestId('print-button')).toBeTruthy();
    view.rerender(<PrintInvoiceModal open invID={2} onClose={close} />);
    expect(screen.queryByTestId('print-button')).toBeNull();
    view.rerender(<PrintInvoiceModal open invID={3} onClose={close} />);
    expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
    await act(async () => { third.resolve(response(3)); });
    await act(async () => { second.resolve(response(2)); });
    expect(screen.getByText('Customer 3')).toBeTruthy();
    expect(screen.queryByText('Customer 2')).toBeNull();
    expect(printer.send).not.toHaveBeenCalled();
  });

  it('rejects error responses and mismatched invoice IDs', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(invoice(1)), { status: 403 }))
      .mockResolvedValueOnce(response(99));
    vi.stubGlobal('fetch', fetchMock);
    const view = render(<PrintInvoiceModal open invID={1} onClose={close} />);
    await screen.findByText('خطأ في تحميل بيانات الفاتورة');
    expect(screen.queryByTestId('print-button')).toBeNull();
    view.rerender(<PrintInvoiceModal open invID={2} onClose={close} />);
    await screen.findByText('خطأ في تحميل بيانات الفاتورة');
    expect(screen.queryByTestId('print-button')).toBeNull();
    expect(printer.send).not.toHaveBeenCalled();
    expect(printer.fallback).not.toHaveBeenCalled();
  });

  it('retains the in-flight print lock and hides prior print feedback on reopening', async () => {
    const pending = deferred<{ ok: boolean }>();
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/receipt-studio/active') return new Response(null, { status: 404 });
      return response(Number(url.split('/').at(-1)));
    });
    vi.stubGlobal('fetch', fetchMock);
    printer.send.mockReturnValueOnce(pending.promise);
    const view = render(<PrintInvoiceModal open invID={1} onClose={close} />);
    const button = await screen.findByTestId('print-button');
    await act(async () => { fireEvent.click(button); });
    expect(printer.send).toHaveBeenCalledTimes(1);
    view.rerender(<PrintInvoiceModal open={false} invID={1} onClose={close} />);
    view.rerender(<PrintInvoiceModal open invID={2} onClose={close} />);
    const next = await screen.findByTestId('print-button') as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    expect(printer.send).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve({ ok: true }); });
    expect(screen.queryByText('تم إرسال الفاتورة إلى قائمة انتظار الطابعة.')).toBeNull();
    expect(next.disabled).toBe(false);
    expect(printer.fallback).not.toHaveBeenCalled();
  });

  it('reopening the same invoice requires a fresh response', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.stubGlobal('fetch', fetchMock);
    const view = render(<PrintInvoiceModal open invID={5} onClose={close} />);
    await act(async () => { first.resolve(response(5)); });
    expect(screen.getByTestId('print-button')).toBeTruthy();
    view.rerender(<PrintInvoiceModal open={false} invID={5} onClose={close} />);
    view.rerender(<PrintInvoiceModal open invID={5} onClose={close} />);
    expect(screen.queryByTestId('print-button')).toBeNull();
    await act(async () => { second.resolve(response(5)); });
    expect(screen.getByTestId('print-button')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(printer.send).not.toHaveBeenCalled();
  });

  it('rejects an invoice without a valid items array', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(
      JSON.stringify({ ...invoice(6), items: null }), { status: 200 },
    )));
    render(<PrintInvoiceModal open invID={6} onClose={close} />);
    await screen.findByText('خطأ في تحميل بيانات الفاتورة');
    expect(screen.queryByTestId('print-button')).toBeNull();
    expect(printer.send).not.toHaveBeenCalled();
  });

  it('does not offer browser fallback for a policy-disabled printer', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/receipt-studio/active') return new Response(null, { status: 404 });
      return response(7);
    }));
    printer.send.mockResolvedValueOnce({ ok: false, code: 'PRINT_DISABLED', userMessage: 'Printing disabled' });
    render(<PrintInvoiceModal open invID={7} onClose={close} />);
    const button = await screen.findByTestId('print-button');
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByText('Printing disabled')).toBeTruthy();
    expect(screen.queryByTestId('invoice-browser-fallback')).toBeNull();
    expect(printer.send).toHaveBeenCalledTimes(1);
    expect(printer.fallback).not.toHaveBeenCalled();
  });
});
