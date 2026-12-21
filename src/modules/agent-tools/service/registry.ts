/**
 * Where the service token registry is read from.
 *
 * Two sources, checked in order:
 *   1. `AGENT_SERVICE_TOKENS` — the JSON document inline in the environment.
 *   2. a file: `AGENT_SERVICE_TOKENS_FILE`, or `deploy/agent-service-tokens.json` beside the app.
 *
 * The file form is what the repo ships: it holds hashes and scope only, so it can be reviewed like
 * any other config. Revoking a token is one edit (drop the entry, or set `revoked: true`) and a
 * deploy; the process does not need a new environment variable to get there.
 *
 * Reading per request (no cache) is deliberate: the file is a few hundred bytes, and a revocation
 * must not wait for a process restart to take effect.
 */
import 'server-only';
import fs from 'fs';
import path from 'path';
import { parseServiceTokenRegistry, type AgentServiceTokenRegistry } from './serviceToken';

export const AGENT_SERVICE_TOKENS_ENV = 'AGENT_SERVICE_TOKENS';
export const AGENT_SERVICE_TOKENS_FILE_ENV = 'AGENT_SERVICE_TOKENS_FILE';
export const DEFAULT_SERVICE_TOKENS_FILE = path.join('deploy', 'agent-service-tokens.json');

export type ServiceRegistryLoad =
  | { readonly ok: true; readonly registry: AgentServiceTokenRegistry; readonly source: string }
  | {
      readonly ok: false;
      readonly code: 'SERVICE_NOT_CONFIGURED' | 'SERVICE_REGISTRY_INVALID';
      readonly message: string;
    };

function parseSource(raw: string, source: string): ServiceRegistryLoad {
  const parsed = parseServiceTokenRegistry(raw);
  if (!parsed.ok) {
    return {
      ok: false,
      code: 'SERVICE_REGISTRY_INVALID',
      message: `Service token registry invalid (${source}): ${parsed.reason}`,
    };
  }
  return { ok: true, registry: parsed.registry, source };
}

export function loadServiceTokenRegistry(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): ServiceRegistryLoad {
  const inline = String(env[AGENT_SERVICE_TOKENS_ENV] ?? '').trim();
  if (inline !== '') return parseSource(inline, `env:${AGENT_SERVICE_TOKENS_ENV}`);

  const configured = String(env[AGENT_SERVICE_TOKENS_FILE_ENV] ?? '').trim();
  const file = configured !== '' ? configured : path.join(cwd, DEFAULT_SERVICE_TOKENS_FILE);

  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return {
      ok: false,
      code: 'SERVICE_NOT_CONFIGURED',
      message: 'Service tokens are not configured',
    };
  }
  return parseSource(raw, `file:${file}`);
}
