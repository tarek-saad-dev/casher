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

  it('passes through a fast response untouched', async () => {
    const response = new Response('ok');
    vi.stubGlobal('fetch', vi.fn(async () => response));
    await expect(fetchWithTimeout('/api/bookings')).resolves.toBe(response);
  });
});
