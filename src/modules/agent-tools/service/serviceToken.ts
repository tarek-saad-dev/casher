/**
 * Service tokens for the read bridge.
 *
 * A service token is a bearer credential for a caller that is not a browser: Instinct, asking over
 * HTTP from a sandbox. It grants no permission of its own. Every call still runs through the route
 * that owns the data, as a real staff identity, so the route's own checks are the authorization.
 * The token only says *which* identity, *which* branches and *which* read tools a caller may use.
 *
 * Stored material is a SHA-256 of the secret part, never the secret. The registry is a plain JSON
 * document that holds nothing but hashes and scope, so it can live in the repo and be reviewed.
 *
 * Token format: `csh_<id>_<secret>`
 *   id     4-40 chars of [A-Za-z0-9-], names the registry entry
 *   secret 32-128 chars of [A-Za-z0-9_-] (32 random bytes, base64url)
 */
import { createHash, timingSafeEqual } from 'crypto';

export const AGENT_SERVICE_TOKEN_PREFIX = 'csh';

export type AgentServiceTokenEntry = {
  /** Stable registry id, the middle segment of the bearer token. */
  readonly id: string;
  /** Human label used in the audit trail. Not a secret. */
  readonly name: string;
  /** SHA-256 (hex) of the secret segment. */
  readonly secretSha256: string;
  readonly tenantId: string;
  /** Staff identity whose own permissions every call runs under. */
  readonly runAsUserId: number;
  /** Branches this token may name. Anything else is refused before a route is touched. */
  readonly branchIds: readonly number[];
  /** `null` means every read tool of the token's scope; an array narrows it. */
  readonly tools: readonly string[] | null;
  readonly expiresAt: string | null;
  readonly revoked: boolean;
  /** Whether this token may call write tools at all. Defaults to false. */
  readonly writes: boolean;
  /** Write tools the owner has explicitly approved. Anything else that needs approval is refused. */
  readonly approvedWrites: readonly string[];
};

export type AgentServiceTokenRegistry = {
  readonly version: 1;
  readonly tokens: readonly AgentServiceTokenEntry[];
};

export type AgentServiceTokenRefusalCode =
  | 'SERVICE_TOKEN_MISSING'
  | 'SERVICE_TOKEN_INVALID'
  | 'SERVICE_TOKEN_EXPIRED'
  | 'SERVICE_TOKEN_REVOKED';

export type AgentServiceTokenRefusal = {
  readonly ok: false;
  readonly status: 401;
  readonly code: AgentServiceTokenRefusalCode;
  readonly message: string;
};

export type AgentServiceTokenGrant = { readonly ok: true; readonly token: AgentServiceTokenEntry };

export type AgentServiceTokenResult = AgentServiceTokenGrant | AgentServiceTokenRefusal;

const TOKEN_PATTERN = /^csh_([A-Za-z0-9-]{4,40})_([A-Za-z0-9_-]{32,128})$/;
const TOKEN_ID_PATTERN = /^[A-Za-z0-9-]{4,40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function hashServiceTokenSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function buildServiceToken(id: string, secret: string): string {
  return `${AGENT_SERVICE_TOKEN_PREFIX}_${id}_${secret}`;
}

export type RegistryParseResult =
  | { readonly ok: true; readonly registry: AgentServiceTokenRegistry }
  | { readonly ok: false; readonly reason: string };

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * Parse and validate the registry. Fail closed: one malformed entry refuses the whole document,
 * because a registry nobody can read is a configuration error, not a reason to serve the entries
 * that happen to parse.
 */
export function parseServiceTokenRegistry(raw: string | null | undefined): RegistryParseResult {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return { ok: false, reason: 'registry is empty' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'registry is not valid JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'registry must be an object' };
  }
  const document = parsed as Record<string, unknown>;
  if (document.version !== 1) return { ok: false, reason: 'registry version must be 1' };
  if (!Array.isArray(document.tokens)) return { ok: false, reason: 'registry.tokens must be an array' };

  const seen = new Set<string>();
  const tokens: AgentServiceTokenEntry[] = [];

  for (const [index, item] of document.tokens.entries()) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return { ok: false, reason: `token ${index} is not an object` };
    }
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!TOKEN_ID_PATTERN.test(id)) return { ok: false, reason: `token ${index} has an invalid id` };
    if (seen.has(id)) return { ok: false, reason: `duplicate token id ${id}` };
    seen.add(id);

    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (name === '' || name.length > 64) return { ok: false, reason: `token ${id} has an invalid name` };

    const secretSha256 =
      typeof entry.secretSha256 === 'string' ? entry.secretSha256.trim().toLowerCase() : '';
    if (!SHA256_PATTERN.test(secretSha256)) {
      return { ok: false, reason: `token ${id} has an invalid secretSha256` };
    }

    const tenantId = typeof entry.tenantId === 'string' ? entry.tenantId.trim() : '';
    if (!UUID_PATTERN.test(tenantId)) return { ok: false, reason: `token ${id} has an invalid tenantId` };

    if (!isPositiveInt(entry.runAsUserId)) {
      return { ok: false, reason: `token ${id} has an invalid runAsUserId` };
    }

    if (!Array.isArray(entry.branchIds) || entry.branchIds.length === 0) {
      return { ok: false, reason: `token ${id} must name at least one branch` };
    }
    const branchIds: number[] = [];
    for (const value of entry.branchIds) {
      if (!isPositiveInt(value)) return { ok: false, reason: `token ${id} has an invalid branch id` };
      if (!branchIds.includes(value)) branchIds.push(value);
    }

    let tools: string[] | null = null;
    if (entry.tools !== null && entry.tools !== undefined) {
      if (!Array.isArray(entry.tools)) {
        return { ok: false, reason: `token ${id} tools must be an array or null` };
      }
      const names: string[] = [];
      for (const value of entry.tools) {
        if (typeof value !== 'string' || value.trim() === '') {
          return { ok: false, reason: `token ${id} has an invalid tool name` };
        }
        const tool = value.trim();
        if (!names.includes(tool)) names.push(tool);
      }
      if (names.length === 0) {
        return { ok: false, reason: `token ${id} tools must be null or a non-empty array` };
      }
      tools = names;
    }

    let expiresAt: string | null = null;
    if (entry.expiresAt !== null && entry.expiresAt !== undefined) {
      if (typeof entry.expiresAt !== 'string') {
        return { ok: false, reason: `token ${id} has an invalid expiresAt` };
      }
      const parsedDate = Date.parse(entry.expiresAt);
      if (Number.isNaN(parsedDate)) return { ok: false, reason: `token ${id} has an invalid expiresAt` };
      expiresAt = new Date(parsedDate).toISOString();
    }

    let approvedWrites: string[] = [];
    if (entry.approvedWrites !== null && entry.approvedWrites !== undefined) {
      if (!Array.isArray(entry.approvedWrites)) {
        return { ok: false, reason: `token ${id} approvedWrites must be an array` };
      }
      approvedWrites = [];
      for (const value of entry.approvedWrites) {
        if (typeof value !== 'string' || value.trim() === '') {
          return { ok: false, reason: `token ${id} has an invalid approved write name` };
        }
        const tool = value.trim();
        if (!approvedWrites.includes(tool)) approvedWrites.push(tool);
      }
    }

    tokens.push({
      id,
      name,
      secretSha256,
      tenantId,
      runAsUserId: entry.runAsUserId,
      branchIds,
      tools,
      expiresAt,
      revoked: entry.revoked === true,
      writes: entry.writes === true,
      approvedWrites,
    });
  }

  if (tokens.length === 0) return { ok: false, reason: 'registry has no tokens' };
  return { ok: true, registry: { version: 1, tokens } };
}

/**
 * Verify an `Authorization` header against the registry.
 *
 * Order matters: the id is looked up first, the secret is compared in constant time, and only then
 * are revocation and expiry reported, so a caller cannot use the refusal code to probe for a valid
 * id with a wrong secret.
 */
export function verifyServiceBearer(
  authorization: string | null | undefined,
  registry: AgentServiceTokenRegistry,
  nowMs: number = Date.now(),
): AgentServiceTokenResult {
  const raw = typeof authorization === 'string' ? authorization.trim() : '';
  const bearer = /^Bearer\s+(.+)$/i.exec(raw);
  if (!bearer) {
    return { ok: false, status: 401, code: 'SERVICE_TOKEN_MISSING', message: 'Missing bearer token' };
  }
  const presented = TOKEN_PATTERN.exec((bearer[1] ?? '').trim());
  if (!presented) {
    return { ok: false, status: 401, code: 'SERVICE_TOKEN_INVALID', message: 'Invalid service token' };
  }
  const id = presented[1] as string;
  const secret = presented[2] as string;
  const token = registry.tokens.find((entry) => entry.id === id);
  if (!token) {
    return { ok: false, status: 401, code: 'SERVICE_TOKEN_INVALID', message: 'Invalid service token' };
  }
  const presentedHash = Buffer.from(hashServiceTokenSecret(secret), 'hex');
  const storedHash = Buffer.from(token.secretSha256, 'hex');
  if (presentedHash.length !== storedHash.length || !timingSafeEqual(presentedHash, storedHash)) {
    return { ok: false, status: 401, code: 'SERVICE_TOKEN_INVALID', message: 'Invalid service token' };
  }
  if (token.revoked) {
    return { ok: false, status: 401, code: 'SERVICE_TOKEN_REVOKED', message: 'Service token revoked' };
  }
  if (token.expiresAt !== null && Date.parse(token.expiresAt) <= nowMs) {
    return { ok: false, status: 401, code: 'SERVICE_TOKEN_EXPIRED', message: 'Service token expired' };
  }
  return { ok: true, token };
}
