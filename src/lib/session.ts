// ──── Server-side session helpers ────
// Uses a signed cookie (base64-encoded JSON + HMAC) for simplicity.
// No external JWT library needed.
//
// Cookie mutation (set/delete) is only safe in Route Handlers / Server Actions.
// getSessionPayload / getSession are read-only and safe in Server Components.

import { cookies } from 'next/headers';
import crypto from 'crypto';
import { decideStaffEpoch, MAX_STAFF_EPOCH, type StaffEpochRead } from './auth/staffSessionEpoch';
import { readStaffEpoch } from './auth/staffEpochRepository';
import { assertStaffEpochStagingDatabase, staffEpochStagingRequested } from './auth/staffEpochStaging';
import {
  BRANCH_SESSION_VERSION,
  type SessionPayload,
  type SessionUser,
} from './session-types';

const COOKIE_NAME = 'pos_session';
const MAX_AGE = 24 * 60 * 60; // 24 hours in seconds

export class SessionConfigError extends Error {
  readonly code = 'SESSION_CONFIG_ERROR' as const;
  constructor(message: string) {
    super(message);
    this.name = 'SessionConfigError';
  }
}

/** Transient authoritative-store failure must not be interpreted as a revoked cookie. */
export class SessionEpochUnavailableError extends Error {
  constructor() { super('SESSION_EPOCH_UNAVAILABLE'); this.name = 'SessionEpochUnavailableError'; }
}

function validCredentialEpoch(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_STAFF_EPOCH;
}

async function loadCredentialEpoch(userId: number): Promise<StaffEpochRead> {
  try {
    // Pre-rollout cookies never load the DB module for this additional check.
    const { getPool } = await import('./db');
    const pool = await getPool();
    if (staffEpochStagingRequested()) await assertStaffEpochStagingDatabase(pool);
    return await readStaffEpoch(pool, userId);
  } catch { return { kind: 'unavailable' }; }
}

function assertEpochAvailable(read: StaffEpochRead) {
  if (read.kind === 'unavailable') throw new SessionEpochUnavailableError();
}

function resolveSessionSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SESSION_SECRET?.trim();
  if (configured) return configured;
  if (env.NODE_ENV === 'production') {
    throw new SessionConfigError('SESSION_SECRET must be configured in production');
  }
  // Development-only fallback — production refuses above.
  return 'hawai-pos-secret-key-change-in-prod';
}

/** Fail fast before DB work when production cannot mint a session cookie. */
export function assertSessionSecretConfigured(
  env: NodeJS.ProcessEnv = process.env,
): void {
  resolveSessionSecret(env);
}

export function getSessionSecretForTests(env: NodeJS.ProcessEnv = process.env): string {
  return resolveSessionSecret(env);
}

/**
 * Cookie Secure flag:
 * - SESSION_COOKIE_SECURE=true|false overrides when explicitly set
 * - otherwise: secure in production, not in development
 */
export function resolveSessionCookieSecure(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.SESSION_COOKIE_SECURE?.trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return env.NODE_ENV === 'production';
}

function sign(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

export function encodeSessionPayload(
  data: SessionPayload,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const secret = resolveSessionSecret(env);
  const json = Buffer.from(JSON.stringify(data)).toString('base64url');
  const sig = sign(json, secret);
  return `${json}.${sig}`;
}

export type DecodeSessionResult =
  | { ok: true; payload: SessionPayload }
  | { ok: false; reason: 'invalid' | 'tampered' | 'expired' | 'legacy' | 'unsupported_version' | 'revoked' };

export function decodeSessionToken(
  token: string,
  env: NodeJS.ProcessEnv = process.env,
  nowSec: number = Math.floor(Date.now() / 1000),
  maxAgeSec: number = MAX_AGE,
): DecodeSessionResult {
  if (typeof token !== 'string' || token.length > 8192) return { ok: false, reason: 'invalid' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'invalid' };
  const [json, sig] = parts;
  const secret = resolveSessionSecret(env);
  const expected = Buffer.from(sign(json, secret), 'ascii');
  if (!/^[A-Za-z0-9_-]{43}$/.test(sig)) return { ok: false, reason: 'tampered' };
  if (!crypto.timingSafeEqual(expected, Buffer.from(sig, 'ascii'))) return { ok: false, reason: 'tampered' };

  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(Buffer.from(json, 'base64url').toString('utf-8')) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'invalid' };
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      !Number.isSafeInteger(raw.iat) || !Number.isSafeInteger(raw.UserID)) {
    return { ok: false, reason: 'invalid' };
  }
  const issuedAt = raw.iat as number;
  // Allow small clock skew, but reject a session dated far in the future.
  if (issuedAt > nowSec + 120 || issuedAt < 0) return { ok: false, reason: 'invalid' };
  if (nowSec - issuedAt > maxAgeSec) return { ok: false, reason: 'expired' };

  if (raw.CredentialEpoch !== undefined && !validCredentialEpoch(raw.CredentialEpoch)) {
    return { ok: false, reason: 'invalid' };
  }

  const hasBranchClaim =
    typeof raw.ActiveBranchID === 'number' &&
    typeof raw.ActiveBranchCode === 'string' &&
    raw.BranchSessionVersion != null;

  if (!hasBranchClaim) return { ok: false, reason: 'legacy' };
  if (raw.BranchSessionVersion !== BRANCH_SESSION_VERSION) {
    return { ok: false, reason: 'unsupported_version' };
  }
  // DRVO-013: the active branch is only meaningful inside a tenant. A session issued without an
  // authoritative tenant binding is treated like a legacy cookie and must re-login.
  if (
    typeof raw.TenantId !== 'string' ||
    !raw.TenantId ||
    typeof raw.MembershipId !== 'string' ||
    !raw.MembershipId
  ) {
    return { ok: false, reason: 'legacy' };
  }

  return {
    ok: true,
    payload: {
      UserID: raw.UserID as number,
      UserName: String(raw.UserName ?? ''),
      UserLevel: (raw.UserLevel === 'admin' ? 'admin' : 'user'),
      ActiveBranchID: raw.ActiveBranchID as number,
      ActiveBranchCode: String(raw.ActiveBranchCode),
      BranchSessionVersion: BRANCH_SESSION_VERSION,
      iat: raw.iat as number,
      ...(validCredentialEpoch(raw.CredentialEpoch) ? { CredentialEpoch: raw.CredentialEpoch } : {}),
      TenantId: raw.TenantId,
      MembershipId: raw.MembershipId,
    },
  };
}

/** Read-only: returns the raw cookie value if present. Does not mutate cookies. */
export async function readSessionCookie(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(COOKIE_NAME)?.value ?? null;
}

/**
 * Read-only verification of the current request cookie.
 * Safe in Server Components — never sets or deletes cookies.
 */
export async function verifySessionCookie(): Promise<DecodeSessionResult | { ok: false; reason: 'missing' }> {
  return verifyStaffSessionToken(await readSessionCookie());
}

/** Shared authoritative verifier for request-bound server handlers. */
export async function verifyStaffSessionToken(token: string | null, readEpoch: (userId:number)=>Promise<StaffEpochRead> = loadCredentialEpoch): Promise<DecodeSessionResult | {ok:false;reason:'missing'}> {
  if (!token) return { ok: false, reason: 'missing' };
  const decoded = decodeSessionToken(token);
  if (!decoded.ok) return decoded;
  if (decoded.payload.CredentialEpoch === undefined) {
    // Strict staging only; production legacy-cookie transition not activated.
    return staffEpochStagingRequested() ? { ok: false, reason: 'legacy' } : decoded;
  }
  const payload = decoded.payload;
  const current = await readEpoch(payload.UserID);
  assertEpochAvailable(current);
  const decision = decideStaffEpoch({ userId: payload.UserID, issuedAt: payload.iat, epoch: payload.CredentialEpoch }, current, {
    nowSec: Math.floor(Date.now() / 1000), legacyUntilSec: 0,
  });
  return decision.ok ? decoded : { ok: false, reason: 'revoked' };
}

/**
 * Create / overwrite the session cookie.
 * Call only from Route Handlers or Server Actions.
 */
export async function createSession(user: SessionUser, credential?: { epoch: number; issuedAt: number }): Promise<void> {
  if (
    user.ActiveBranchID == null ||
    !user.ActiveBranchCode ||
    user.BranchSessionVersion !== BRANCH_SESSION_VERSION
  ) {
    throw new Error('createSession requires Phase 1B branch claims');
  }
  if (!user.TenantId || !user.MembershipId) {
    throw new Error('createSession requires an authoritative tenant binding (DRVO-013)');
  }
  const now = Math.floor(Date.now() / 1000);
  // Only an already-authorized server caller may supply a credential proof.
  // Staging-only login/signup supply one. Never mint a newer epoch
  // by silently reading the current DB value during branch renewal.
  if (staffEpochStagingRequested() && credential === undefined) throw new Error('SESSION_CREDENTIAL_PROOF_REQUIRED');
  if (credential !== undefined) {
    if (!validCredentialEpoch(credential.epoch) || !Number.isSafeInteger(credential.issuedAt) ||
        credential.issuedAt < 0 || credential.issuedAt > now + 120 || now - credential.issuedAt >= MAX_AGE) {
      throw new Error('SESSION_CREDENTIAL_PROOF_INVALID');
    }
    const current = await loadCredentialEpoch(user.UserID);
    assertEpochAvailable(current);
    if (!decideStaffEpoch({ userId: user.UserID, issuedAt: credential.issuedAt, epoch: credential.epoch }, current, {
      nowSec: now, legacyUntilSec: 0,
    }).ok) throw new Error('SESSION_CREDENTIAL_REVOKED');
  }
  const payload: SessionPayload = {
    UserID: user.UserID,
    UserName: user.UserName,
    UserLevel: user.UserLevel,
    ActiveBranchID: user.ActiveBranchID,
    ActiveBranchCode: user.ActiveBranchCode,
    BranchSessionVersion: BRANCH_SESSION_VERSION,
    iat: credential?.issuedAt ?? now,
    ...(credential ? { CredentialEpoch: credential.epoch } : {}),
    TenantId: user.TenantId,
    MembershipId: user.MembershipId,
  };
  const token = encodeSessionPayload(payload);
  if (credential) {
    const remaining = MAX_AGE - Math.max(0, Math.floor(Date.now() / 1000) - credential.issuedAt);
    if (remaining <= 0) throw new Error('SESSION_CREDENTIAL_PROOF_EXPIRED');
    await setSessionCookie(token, remaining);
  } else {
    await setSessionCookie(token);
  }
}

/**
 * Set the session cookie value.
 * Call only from Route Handlers or Server Actions.
 */
export async function setSessionCookie(token: string, maxAge = MAX_AGE): Promise<void> {
  const jar = await cookies();
  jar.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: resolveSessionCookieSecure(),
    path: '/',
    maxAge,
  });
}

/**
 * Delete the session cookie.
 * Call only from Route Handlers or Server Actions — never from Server Components.
 */
export async function deleteSessionCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(COOKIE_NAME);
}

/**
 * Read-only session payload.
 * Invalid/legacy/expired cookies return null without mutating cookies.
 */
export async function getSessionPayload(): Promise<SessionPayload | null> {
  const verified = await verifySessionCookie();
  if (!verified.ok) return null;
  return verified.payload;
}

/** Read-only session user. Safe in Server Components. */
export async function getSession(): Promise<SessionUser | null> {
  const payload = await getSessionPayload();
  if (!payload) return null;
  return {
    UserID: payload.UserID,
    UserName: payload.UserName,
    UserLevel: payload.UserLevel,
    ActiveBranchID: payload.ActiveBranchID,
    ActiveBranchCode: payload.ActiveBranchCode,
    BranchSessionVersion: payload.BranchSessionVersion,
    ...(payload.TenantId ? { TenantId: payload.TenantId } : {}),
    ...(payload.MembershipId ? { MembershipId: payload.MembershipId } : {}),
  };
}

/**
 * Destroy the session cookie.
 * Call only from Route Handlers or Server Actions.
 */
export async function destroySession(): Promise<void> {
  await deleteSessionCookie();
}

export { COOKIE_NAME, MAX_AGE as SESSION_MAX_AGE, BRANCH_SESSION_VERSION };
