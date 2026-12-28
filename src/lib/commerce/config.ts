/**
 * CUT STORE switches (owner plan 2026-12-28). Everything here is off unless switched on:
 * CUT_STORE_ENABLED=true opens the public store API; admin APIs answer always (for setup)
 * but write only to the commerce tables. Pure: no server imports, safe in tests.
 */
export function cutStoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CUT_STORE_ENABLED === 'true';
}

/** Branches that may sell online and hand over orders. Default: Gleem (1) and Camp Caesar (3). */
export function cutStoreBranchIds(env: NodeJS.ProcessEnv = process.env): number[] {
  const raw = (env.CUT_STORE_BRANCH_IDS ?? '1,3').split(',').map((s) => Number(s.trim()));
  const ids = raw.filter((n) => Number.isInteger(n) && n > 0);
  return ids.length ? [...new Set(ids)] : [1, 3];
}

/** Minutes an unpaid order keeps its stock before the reservation expires. */
export function reservationMinutes(paymentMethod: string, env: NodeJS.ProcessEnv = process.env): number {
  const online = paymentMethod === 'CARD' || paymentMethod === 'WALLET';
  const key = online ? 'CUT_STORE_ONLINE_PAYMENT_HOLD_MINUTES' : 'CUT_STORE_OFFLINE_HOLD_MINUTES';
  const fallback = online ? 30 : 72 * 60;
  const n = Number(env[key]);
  return Number.isInteger(n) && n >= 5 && n <= 14 * 24 * 60 ? n : fallback;
}

/** Flat delivery fee in EGP until a shipping partner is chosen. 0 means not offered yet. */
export function flatDeliveryFee(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.CUT_STORE_DELIVERY_FEE_EGP);
  return Number.isFinite(n) && n >= 0 && n <= 1000 ? Math.round(n * 100) / 100 : 0;
}

/** Delivery stays off until the owner picks a shipping partner and a fee. */
export function deliveryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CUT_STORE_DELIVERY_ENABLED === 'true';
}
