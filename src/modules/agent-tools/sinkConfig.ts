/**
 * Which sink the agent tool trail writes to, decided by configuration.
 *
 * Default is the structured log line, in every environment, so nothing changes until someone sets
 * a value. The SQL sink is selected only when the Phase 1 flag is on *and* the matching variable
 * says `sql`: with `AGENT_TOOLS_P1` off there is no new SQL traffic at all, and an unrecognised
 * value falls back to the log sink instead of guessing.
 *
 * Two variables, not one, so audit and escalation can move to SQL separately. A half-migrated
 * deployment is a valid state: escalation rows in the table, audit lines in the log.
 */
import 'server-only';
import { isAgentToolsP1Enabled } from './featureFlag';
import { logAgentToolAudit, type AgentToolAuditSink } from './audit';
import { logAgentEscalation, type AgentEscalationSink } from './escalation';
import { createSqlAuditSink, createSqlEscalationSink } from './sqlSinks';

export const AGENT_TOOL_AUDIT_SINK_ENV = 'AGENT_TOOL_AUDIT_SINK';
export const AGENT_TOOL_ESCALATION_SINK_ENV = 'AGENT_TOOL_ESCALATION_SINK';

export type AgentToolSinkKind = 'log' | 'sql';

/** `sql` only when the value says so; anything else, including empty, means the log sink. */
export function agentToolSinkKind(raw: string | undefined): AgentToolSinkKind {
  return String(raw ?? '').trim().toLowerCase() === 'sql' ? 'sql' : 'log';
}

export function selectAgentToolAuditSink(env: NodeJS.ProcessEnv = process.env): AgentToolAuditSink {
  if (!isAgentToolsP1Enabled(env)) return logAgentToolAudit;
  return agentToolSinkKind(env[AGENT_TOOL_AUDIT_SINK_ENV]) === 'sql'
    ? createSqlAuditSink()
    : logAgentToolAudit;
}

export function selectAgentToolEscalationSink(
  env: NodeJS.ProcessEnv = process.env,
): AgentEscalationSink {
  if (!isAgentToolsP1Enabled(env)) return logAgentEscalation;
  return agentToolSinkKind(env[AGENT_TOOL_ESCALATION_SINK_ENV]) === 'sql'
    ? createSqlEscalationSink()
    : logAgentEscalation;
}
