import { createHash } from 'node:crypto';

type Bucket = { count: number; expiresAt: number };
type Decision = { allowed: true; release: () => void } | { allowed: false; retryAfter: number; reason: 'rate' | 'busy' };
type Policy = { windowMs: number; pairLimit: number; ipLimit: number; maxBuckets: number; maxConcurrent: number };
export const LOGIN_ADMISSION_POLICY: Readonly<Policy> = {
  windowMs: 60_000, pairLimit: 8, ipLimit: 60, maxBuckets: 4096, maxConcurrent: 12,
};

/**
 * Per-process defence in depth. No permanent account lockout, DB writes, timers,
 * persisted identifiers or external dependency. Trusted edge rate limiting is
 * still required in production; counters reset on restart and are not shared.
 */
export function createLoginAdmission(policy: Readonly<Policy> = LOGIN_ADMISSION_POLICY) {
  const buckets = new Map<string, Bucket>();
  let active = 0;
  let nextSweep = 0;
  const denied = (retryAfter: number, reason: 'rate' | 'busy'): Decision =>
    ({ allowed: false, retryAfter: Math.max(1, Math.ceil(retryAfter / 1000)), reason });
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  function acquire(ip: string, loginName: string, now = Date.now()): Decision {
    if (active >= policy.maxConcurrent) return denied(1000, 'busy');
    if (now >= nextSweep) {
      for (const [key, value] of buckets) if (value.expiresAt <= now) buckets.delete(key);
      nextSweep = now + policy.windowMs;
    }
    // Login lookup uses case-insensitive collation. Avoid storing raw login names or IPs.
    const client = ip || 'anonymous';
    const keys = ['ip:' + digest(client), 'pair:' + digest(JSON.stringify([client, loginName.trim().normalize('NFC').toLowerCase()]))];
    const limits = [policy.ipLimit, policy.pairLimit];
    const current = keys.map(key => {
      const value = buckets.get(key);
      if (value && value.expiresAt <= now) { buckets.delete(key); return undefined; }
      return value;
    });
    for (let i=0; i<keys.length; i++) {
      if (current[i] && current[i]!.count >= limits[i]) return denied(current[i]!.expiresAt-now, 'rate');
    }
    if (buckets.size + current.filter(x=>!x).length > policy.maxBuckets) {
      // Reclaim expired entries on pressure; never evict a live limit to admit a new key.
      for (const [key, value] of buckets) if (value.expiresAt <= now) buckets.delete(key);
      if (buckets.size + current.filter(x=>!x).length > policy.maxBuckets) return denied(policy.windowMs, 'rate');
    }
    keys.forEach((key,i) => {
      const bucket = current[i] ?? { count: 0, expiresAt: now + policy.windowMs };
      bucket.count++;
      buckets.set(key,bucket);
    });
    active++;
    let released = false;
    return { allowed: true, release: () => { if (!released) { released = true; active--; } } };
  }
  return { acquire, size: () => buckets.size, inFlight: () => active };
}
export const loginAdmission = createLoginAdmission();
