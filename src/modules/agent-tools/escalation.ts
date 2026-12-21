/**
 * Escalation contract.
 *
 * When the bot cannot act it does not improvise and it does not stay silent. It writes one
 * escalation record that says what was asked, what it tried, why it stopped, where it was, and who
 * it was acting as - so the developer bot picks up a described failure instead of reconstructing a
 * turn from logs.
 *
 * The record is a contract, not a table yet: Phase 1 writes it through the structured logger. The
 * storage shape the SQL sink will use is in docs/agent-tools/ESCALATION.md, and creating that table
 * is a migration decision, not part of this module.
 */
import 'server-only';
import { randomUUID } from 'crypto';
import { createLogger } from '@/lib/observability/logger';
import type { AgentToolCallResult } from './execute';

export const AGENT_ESCALATION_CONTRACT_VERSION = 1;

/** Longest requester text kept on a record; the rest is dropped, never truncated mid-word silently. */
export const MAX_ESCALATION_REQUEST_CHARS = 500;

export type AgentEscalationReason =
  | 'no_tool'
  | 'permission_denied'
  | 'invalid_input'
  | 'route_error'
  | 'turn_limit'
  | 'unsupported_write';

export type AgentEscalationStep = {
  readonly tool: string;
  readonly code: string | null;
  readonly httpStatus: number | null;
};

export type AgentEscalation = {
  readonly escalationId: string;
  readonly contractVersion: number;
  /** ISO-8601, UTC. */
  readonly at: string;
  readonly reason: AgentEscalationReason;
  /** What was asked, in the requester's words, bounded and control-character-free. */
  readonly requested: string;
  /** Every tool call the turn attempted, with its outcome code. */
  readonly attempted: readonly AgentEscalationStep[];
  /** The refusal the caller saw, verbatim from the gate or the route. */
  readonly refusal: string;
  /** Where it happened: the route or screen the request came from, when known. */
  readonly screen: string | null;
  readonly session: {
    readonly userId: number | null;
    readonly tenantId: string | null;
    readonly branchId: number | null;
  };
  readonly turnId: string | null;
  readonly requestId: string | null;
  /** Stable grouping key: `<reason>:<tool or route>`. */
  readonly tag: string;
  /** Set once a ticket exists for this record; null until a ticket store writes one back. */
  readonly ticketRef: string | null;
};

export type AgentEscalationSink = (record: AgentEscalation) => void | Promise<void>;

const escalationLogger = createLogger({ scope: 'agent-tools' });

/** Default sink: one structured line, same logger as the audit trail. */
export const logAgentEscalation: AgentEscalationSink = (record) => {
  escalationLogger.warn('agent_escalation', { ...record });
};

const GATE_CODES = new Set([
  'SESSION_REQUIRED',
  'PAGE_FORBIDDEN',
  'ADMIN_REQUIRED',
  'SUPER_ADMIN_REQUIRED',
  'ACTIVE_BRANCH_REQUIRED',
  'BRANCH_OPERATION_FORBIDDEN',
  'BRANCH_ADMIN_REQUIRED',
  'UNKNOWN_CHECK',
  'ROUTE_DENIED',
]);

/**
 * Why a failed tool result means the bot cannot act, or null when the failure is not an escalation
 * (a disabled flag is a configuration state, not a request the bot failed to serve).
 */
export function escalationReasonForResult(
  result: AgentToolCallResult,
): AgentEscalationReason | null {
  if (result.ok) return null;
  const code = result.code;
  // Configuration states, not requests the bot failed to serve: the tool surface is off, or this
  // branch is outside the pilot. Escalating them would ask a developer to fix a decision.
  if (code === 'AGENT_TOOLS_DISABLED') return null;
  if (code === 'BRANCH_NOT_IN_PILOT') return null;
  if (code === 'TOOL_CALL_LIMIT') return 'turn_limit';
  if (code === 'UNKNOWN_TOOL') return 'no_tool';
  if (code === 'INVALID_INPUT') return 'invalid_input';
  if (GATE_CODES.has(code)) return 'permission_denied';
  return 'route_error';
}

function boundRequested(value: string | null | undefined): string {
  if (!value) return '';
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > MAX_ESCALATION_REQUEST_CHARS
    ? `${cleaned.slice(0, MAX_ESCALATION_REQUEST_CHARS)}…`
    : cleaned;
}

export function buildAgentEscalation(input: {
  readonly reason: AgentEscalationReason;
  readonly requested?: string | null;
  readonly attempted: readonly AgentToolCallResult[];
  readonly refusal: string;
  readonly screen?: string | null;
  readonly session: AgentEscalation['session'];
  readonly turnId?: string | null;
  readonly requestId?: string | null;
  readonly tool?: string | null;
  readonly at?: string;
  readonly escalationId?: string;
}): AgentEscalation {
  const steps: AgentEscalationStep[] = input.attempted.map((result) => ({
    tool: result.tool,
    code: result.ok ? null : result.code,
    httpStatus: result.status,
  }));
  const focus = input.tool ?? steps[0]?.tool ?? input.screen ?? 'turn';
  return {
    escalationId: input.escalationId ?? randomUUID(),
    contractVersion: AGENT_ESCALATION_CONTRACT_VERSION,
    at: input.at ?? new Date().toISOString(),
    reason: input.reason,
    requested: boundRequested(input.requested),
    attempted: steps,
    refusal: input.refusal,
    screen: input.screen ?? null,
    session: input.session,
    turnId: input.turnId ?? null,
    requestId: input.requestId ?? null,
    tag: `${input.reason}:${focus}`,
    ticketRef: null,
  };
}
