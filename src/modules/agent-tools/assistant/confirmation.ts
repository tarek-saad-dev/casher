/**
 * The confirmation step for actions that cannot be undone.
 *
 * The model proposes the action; the server does not run it. It hands back a short, signed token
 * that says exactly which tool with which arguments, for which user and branch, until when. The
 * cashier sees the action in words, and only a second request carrying that token runs it.
 *
 * Why a token and not a stored row: the panel is stateless between messages, and a signed token is
 * the smallest thing that can prove "this is the action you were just shown" without adding a table
 * to the database for it. The signature binds the tool, the arguments, the user and the branch, so a
 * token cannot be replayed by another user, on another branch, or after it expires.
 */
import 'server-only';
import { createHmac, timingSafeEqual } from 'crypto';

/** Long enough to read the card, short enough that a stale card cannot be approved hours later. */
export const CONFIRM_TOKEN_TTL_MS = 10 * 60 * 1000;

export type PendingWriteInput = Readonly<Record<string, string | number | boolean | null>>;

export type PendingWrite = {
  readonly tool: string;
  readonly input: PendingWriteInput;
};

type TokenPayload = {
  readonly v: 1;
  readonly t: string;
  readonly i: PendingWriteInput;
  readonly u: number;
  readonly b: number | null;
  readonly e: number;
};

export type ConfirmTokenResult =
  | { readonly ok: true; readonly action: PendingWrite }
  | { readonly ok: false; readonly code: 'CONFIRM_UNAVAILABLE' | 'CONFIRM_TOKEN_INVALID' | 'CONFIRM_TOKEN_EXPIRED' | 'CONFIRM_TOKEN_MISMATCH' };

/**
 * The key that signs pending actions. A dedicated variable wins; otherwise the session secret the
 * app already runs with. With neither there is no key, and confirmation-required writes are refused
 * rather than run unconfirmed.
 */
export function resolveConfirmSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const dedicated = String(env.AGENT_ASSISTANT_CONFIRM_SECRET ?? '').trim();
  if (dedicated !== '') return dedicated;
  const session = String(env.SESSION_SECRET ?? '').trim();
  return session === '' ? null : session;
}

function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function signPendingWrite(
  action: PendingWrite,
  input: {
    readonly secret: string;
    readonly userId: number;
    readonly branchId: number | null;
    readonly now?: number;
    readonly ttlMs?: number;
  },
): string {
  const payload: TokenPayload = {
    v: 1,
    t: action.tool,
    i: action.input,
    u: input.userId,
    b: input.branchId,
    e: (input.now ?? Date.now()) + (input.ttlMs ?? CONFIRM_TOKEN_TTL_MS),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${sign(encoded, input.secret)}`;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function verifyPendingWrite(
  token: string,
  input: {
    readonly secret: string;
    readonly userId: number;
    readonly branchId: number | null;
    readonly now?: number;
  },
): ConfirmTokenResult {
  const [encoded, signature] = token.split('.');
  if (!encoded || !signature) return { ok: false, code: 'CONFIRM_TOKEN_INVALID' };
  if (!safeEqual(signature, sign(encoded, input.secret))) {
    return { ok: false, code: 'CONFIRM_TOKEN_INVALID' };
  }

  let payload: TokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
  } catch {
    return { ok: false, code: 'CONFIRM_TOKEN_INVALID' };
  }
  if (payload.v !== 1 || typeof payload.t !== 'string' || typeof payload.e !== 'number') {
    return { ok: false, code: 'CONFIRM_TOKEN_INVALID' };
  }
  if (payload.u !== input.userId || payload.b !== input.branchId) {
    return { ok: false, code: 'CONFIRM_TOKEN_MISMATCH' };
  }
  if ((input.now ?? Date.now()) > payload.e) {
    return { ok: false, code: 'CONFIRM_TOKEN_EXPIRED' };
  }
  if (typeof payload.i !== 'object' || payload.i === null) {
    return { ok: false, code: 'CONFIRM_TOKEN_INVALID' };
  }
  return { ok: true, action: { tool: payload.t, input: payload.i } };
}
