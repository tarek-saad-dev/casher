/**
 * A new POS sale carries one requestId. When the answer to its save is lost (the app restarting
 * during a release, a gateway timeout), the sale may already be committed. Asking again with the
 * same body and requestId is safe: the server replays the committed sale instead of making a second
 * invoice. This retries only lost answers (network error, 502/503/504), never a real refusal.
 */
export const SALE_RECOVERY_DELAYS_MS: readonly number[] = [1500, 3000, 5000, 8000, 12000];

const LOST_ANSWER = new Set([502, 503, 504]);

export async function fetchSaleWithRecovery(
  send: () => Promise<Response>,
  options: { delays?: readonly number[]; sleep?: (ms: number) => Promise<void>; onRetry?: (attempt: number) => void } = {},
): Promise<Response> {
  const delays = options.delays ?? SALE_RECOVERY_DELAYS_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await send();
      if (!LOST_ANSWER.has(res.status) || attempt >= delays.length) return res;
    } catch (error) {
      if (attempt >= delays.length) throw error;
    }
    options.onRetry?.(attempt + 1);
    await sleep(delays[attempt]);
  }
}
