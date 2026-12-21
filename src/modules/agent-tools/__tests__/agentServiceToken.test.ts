import { describe, expect, it } from 'vitest';
import {
  buildServiceToken,
  hashServiceTokenSecret,
  parseServiceTokenRegistry,
  verifyServiceBearer,
  type AgentServiceTokenEntry,
  type AgentServiceTokenRegistry,
} from '../service/serviceToken';

const TENANT = '413d433e-f36b-1410-8820-009ec495c7e1';
const SECRET = 's'.repeat(43);
const ID = 'inst-tg-01';

function entry(overrides: Partial<AgentServiceTokenEntry> = {}): AgentServiceTokenEntry {
  return {
    id: ID,
    name: 'Instinct Telegram',
    secretSha256: hashServiceTokenSecret(SECRET),
    tenantId: TENANT,
    runAsUserId: 13,
    branchIds: [1],
    tools: null,
    expiresAt: null,
    revoked: false,
    writes: false,
    approvedWrites: [],
    ...overrides,
  };
}

function registry(tokens: AgentServiceTokenEntry[]): AgentServiceTokenRegistry {
  return { version: 1, tokens };
}

const document = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({ version: 1, tokens: [{ ...entry(), ...overrides }] });

describe('service token registry parsing', () => {
  it('accepts a well formed document and normalises the hash to lower case', () => {
    const parsed = parseServiceTokenRegistry(document({ secretSha256: hashServiceTokenSecret(SECRET).toUpperCase() }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.registry.tokens[0]!.secretSha256).toBe(hashServiceTokenSecret(SECRET));
  });

  it('refuses the whole document when one entry is malformed', () => {
    expect(parseServiceTokenRegistry('not json').ok).toBe(false);
    expect(parseServiceTokenRegistry(JSON.stringify({ version: 2, tokens: [] })).ok).toBe(false);
    expect(parseServiceTokenRegistry(JSON.stringify({ version: 1, tokens: [] })).ok).toBe(false);
    expect(parseServiceTokenRegistry(document({ branchIds: [] })).ok).toBe(false);
    expect(parseServiceTokenRegistry(document({ branchIds: [1, 0] })).ok).toBe(false);
    expect(parseServiceTokenRegistry(document({ tenantId: 'not-a-uuid' })).ok).toBe(false);
    expect(parseServiceTokenRegistry(document({ runAsUserId: 0 })).ok).toBe(false);
    expect(parseServiceTokenRegistry(document({ secretSha256: 'abc' })).ok).toBe(false);
    expect(parseServiceTokenRegistry(document({ tools: [] })).ok).toBe(false);
    expect(parseServiceTokenRegistry(document({ expiresAt: 'tomorrow' })).ok).toBe(false);
  });

  it('deduplicates branches and tool names', () => {
    const parsed = parseServiceTokenRegistry(document({ branchIds: [1, 1, 2], tools: ['a', 'a'] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.registry.tokens[0]!.branchIds).toEqual([1, 2]);
    expect(parsed.registry.tokens[0]!.tools).toEqual(['a']);
  });
});

describe('service bearer verification', () => {
  const token = buildServiceToken(ID, SECRET);

  it('accepts the matching token', () => {
    const result = verifyServiceBearer(`Bearer ${token}`, registry([entry()]));
    expect(result.ok).toBe(true);
  });

  it('refuses a missing header', () => {
    const result = verifyServiceBearer(null, registry([entry()]));
    expect(result).toMatchObject({ ok: false, code: 'SERVICE_TOKEN_MISSING', status: 401 });
  });

  it('refuses a wrong secret and an unknown id with the same code', () => {
    const wrongSecret = verifyServiceBearer(`Bearer ${buildServiceToken(ID, 'x'.repeat(43))}`, registry([entry()]));
    const unknownId = verifyServiceBearer(`Bearer ${buildServiceToken('other-id', SECRET)}`, registry([entry()]));
    expect(wrongSecret).toMatchObject({ ok: false, code: 'SERVICE_TOKEN_INVALID' });
    expect(unknownId).toMatchObject({ ok: false, code: 'SERVICE_TOKEN_INVALID' });
  });

  it('refuses a revoked token', () => {
    const result = verifyServiceBearer(`Bearer ${token}`, registry([entry({ revoked: true })]));
    expect(result).toMatchObject({ ok: false, code: 'SERVICE_TOKEN_REVOKED' });
  });

  it('refuses an expired token', () => {
    const result = verifyServiceBearer(
      `Bearer ${token}`,
      registry([entry({ expiresAt: '2026-12-20T00:00:00.000Z' })]),
      Date.parse('2026-12-21T00:00:00.000Z'),
    );
    expect(result).toMatchObject({ ok: false, code: 'SERVICE_TOKEN_EXPIRED' });
  });

  it('refuses a token that is not in the service format', () => {
    expect(verifyServiceBearer('Bearer abc', registry([entry()]))).toMatchObject({
      ok: false,
      code: 'SERVICE_TOKEN_INVALID',
    });
  });
});
