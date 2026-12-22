/**
 * One audit line per tool call.
 *
 * The line records who called, which tool, a hash of the arguments, the result status, the tenant
 * and branch the call ran under, and when. Argument *values* are never stored: the hash is enough
 * to prove two calls were identical, and keeps customer names, phone numbers and amounts out of
 * log sinks.
 *
 * The sink is pluggable: the structured log line is the default in every environment, and
 * `createSqlAuditSink` writes the same fields to `dbo.TblAgentToolAudit` when configuration selects
 * it. Call sites do not change when the sink does.
 */
import 'server-only';
import { createHash, randomUUID } from 'crypto';
import { createLogger } from '@/lib/observability/logger';
import { AGENT_TOOL_CATALOG_VERSION } from './types';

export type AgentToolAuditStatus =
  | 'success'
  | 'denied'
  | 'error'
  | 'invalid_input'
  | 'unknown_tool'
  | 'disabled'
  | 'rate_limited';

export const AGENT_TOOL_AUDIT_CONTRACT_VERSION = 1;

/**
 * Who asked. A staff member asking through the in-POS assistant is `staff`; Instinct asking over the
 * read bridge is `instinct`, and `actorRef` carries the service token's label. Defaults keep every
 * existing call site honest without touching it.
 */
export type AgentToolActor = 'staff' | 'instinct';

export type AgentToolAuditEntry = {
  readonly auditId: string;
  readonly contractVersion: number;
  /** ISO-8601 timestamp, UTC. */
  readonly at: string;
  readonly tool: string;
  readonly catalogVersion: number;
  readonly userId: number | null;
  readonly tenantId: string | null;
  readonly branchId: number | null;
  /** sha256 of the canonical argument object; values are never stored. */
  readonly argsHash: string;
  readonly status: AgentToolAuditStatus;
  readonly httpStatus: number | null;
  readonly errorCode: string | null;
  readonly durationMs: number;
  readonly requestId: string | null;
  /** Defaults to `staff` when absent, so older call sites keep their meaning. */
  readonly actor?: AgentToolActor;
  /** Service token label when `actor` is `instinct`; null otherwise. */
  readonly actorRef?: string | null;
  /**
   * The name behind `userId`, when the gate resolved one. The row already carries the id; this is the
   * readable half, so a staff write reads as the employee who typed it and not as the bot.
   */
  readonly actorName?: string | null;
};

export type AgentToolAuditSink = (entry: AgentToolAuditEntry) => void | Promise<void>;

const auditLogger = createLogger({ scope: 'agent-tools' });

/** Default sink: one structured JSON line, tagged with the same logger the app already uses. */
export const logAgentToolAudit: AgentToolAuditSink = (entry) => {
  auditLogger.info('agent_tool_call', { ...entry });
};

/** Deterministic JSON: object keys sorted at every depth, `undefined` dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function hashAgentToolArgs(args: unknown): string {
  return createHash('sha256').update(canonicalJson(args)).digest('hex');
}

export function newAuditId(): string {
  return randomUUID();
}

export function buildAuditEntry(input: {
  tool: string;
  caller: { userId: number | null; tenantId: string | null; branchId: number | null };
  args: unknown;
  status: AgentToolAuditStatus;
  httpStatus?: number | null;
  errorCode?: string | null;
  durationMs: number;
  requestId?: string | null;
  actor?: AgentToolActor;
  actorRef?: string | null;
  actorName?: string | null;
  at?: string;
}): AgentToolAuditEntry {
  return {
    auditId: newAuditId(),
    contractVersion: AGENT_TOOL_AUDIT_CONTRACT_VERSION,
    at: input.at ?? new Date().toISOString(),
    tool: input.tool,
    catalogVersion: AGENT_TOOL_CATALOG_VERSION,
    userId: input.caller.userId,
    tenantId: input.caller.tenantId,
    branchId: input.caller.branchId,
    argsHash: hashAgentToolArgs(input.args),
    status: input.status,
    httpStatus: input.httpStatus ?? null,
    errorCode: input.errorCode ?? null,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    requestId: input.requestId ?? null,
    actor: input.actor ?? 'staff',
    actorRef: input.actorRef ?? null,
    actorName: input.actorName ?? null,
  };
}
