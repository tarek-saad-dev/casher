import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWithTimeout, isTimeoutError } from '../fetchWithTimeout';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('fetchWithTimeout', () => {
  it('aborts a stalled request so loading states can clear', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_input: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
      }),
    );
    const pending = fetchWithTimeout('/api/bookings', {}, 15000);
    const assertion = expect(pending).rejects.toSatisfy(isTimeoutError);
    await vi.advanceTimersByTimeAsync(15000);
    await assertion;
  });

  it('bounds the body read too: a stalled res.json() rejects at the deadline', async () => {
    vi.useFakeTimers();
    // Headers arrive immediately; the body never does (deploy-window
    // stall). Clearing the timer on headers left res.json() hanging
    // forever and the caller's loading state stuck (PR #639).
    vi.stubGlobal('fetch', (_input: string, init: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          init.signal?.addEventListener('abort', () =>
            controller.error(new DOMException('Aborted', 'AbortError')),
          );
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    });
    const res = await fetchWithTimeout('/api/bookings', {}, 15000);
    const pending = res.json();
    const assertion = expect(pending).rejects.toSatisfy(isTimeoutError);
    await vi.advanceTimersByTimeAsync(15000);
    await assertion;
  });

  it('passes through a fast response untouched', async () => {
    const response = new Response('ok');
    vi.stubGlobal('fetch', vi.fn(async () => response));
    await expect(fetchWithTimeout('/api/bookings')).resolves.toBe(response);
  });

  it('dispatches an error-toast event only when the caller opts in', async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));

    await expect(fetchWithTimeout('/api/x')).rejects.toThrow('offline');
    expect(dispatchEvent).not.toHaveBeenCalled();

    await expect(
      fetchWithTimeout('/api/x', { reportErrorToast: 'تعذر التحميل' }),
    ).rejects.toThrow('offline');
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    const event = dispatchEvent.mock.calls[0][0] as CustomEvent<{ message: string }>;
    expect(event.type).toBe('operational-error-toast');
    expect(event.detail.message).toBe('تعذر التحميل');
  });

  it('does not report caller-initiated aborts', async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    const caller = new AbortController();
    caller.abort();
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new DOMException('Aborted', 'AbortError');
    }));
    await expect(
      fetchWithTimeout('/api/x', { signal: caller.signal, reportErrorToast: true }),
    ).rejects.toSatisfy(isTimeoutError);
    expect(dispatchEvent).not.toHaveBeenCalled();
  });
});
