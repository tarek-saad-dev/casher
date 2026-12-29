import { describe, expect, it, vi } from 'vitest';
import { fetchSaleWithRecovery } from '../saleSaveRecovery';

const res = (status: number) => new Response(status === 201 ? '{"invID":12429}' : '<html>bad gateway</html>', { status });
const noSleep = async () => {};

describe('fetchSaleWithRecovery', () => {
  it('asks again after a lost answer and returns the replayed sale', async () => {
    const send = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(res(502)).mockResolvedValueOnce(res(201));
    const out = await fetchSaleWithRecovery(send, { sleep: noSleep });
    expect(out.status).toBe(201);
    expect(send).toHaveBeenCalledTimes(3);
  });
  it('never retries a real answer, even a refusal', async () => {
    for (const status of [201, 400, 409, 500]) {
      const send = vi.fn().mockResolvedValue(res(status));
      expect((await fetchSaleWithRecovery(send, { sleep: noSleep })).status).toBe(status);
      expect(send).toHaveBeenCalledTimes(1);
    }
  });
  it('gives up after the last delay and hands back the lost answer', async () => {
    const send = vi.fn().mockResolvedValue(res(503));
    const out = await fetchSaleWithRecovery(send, { sleep: noSleep, delays: [1, 1] });
    expect(out.status).toBe(503);
    expect(send).toHaveBeenCalledTimes(3);
    const failing = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchSaleWithRecovery(failing, { sleep: noSleep, delays: [1] })).rejects.toThrow('Failed to fetch');
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
