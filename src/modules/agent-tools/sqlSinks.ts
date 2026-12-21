/**
 * SQL sinks for the agent tool trail.
 *
 * The audit and escalation contracts were written against pluggable sinks from the start, so
 * storage is a sink swap, not a call-site change: `createSqlAuditSink` satisfies
 * `AgentToolAuditSink` and `createSqlEscalationSink` satisfies `AgentEscalationSink`.
 *
 * Both write through the app's own pool with bound parameters only. No argument value ever
 * reaches these rows: the audit row keeps the argument hash the log sink already emits, and the
 * escalation row keeps the requester's text the log sink already bounded.
 *
 * Every string is clipped to the column width before it is bound, so one long refusal or request
 * id cannot turn a recorded call into a failed insert.
 */
import 'server-only';
import { getPool, sql } from '@/lib/db';
import type { AgentToolAuditEntry, AgentToolAuditSink } from './audit';
import type { AgentEscalation, AgentEscalationSink } from './escalation';

/** The minimum of `mssql.ConnectionPool` these sinks use, so tests can pass a recording fake. */
export type AgentToolSqlRequest = {
  input(name: string, type: unknown, value: unknown): AgentToolSqlRequest;
  query(statement: string): Promise<unknown>;
};

export type AgentToolSqlPool = { request(): AgentToolSqlRequest };

export type AgentToolSqlSinkDeps = {
  /** Defaults to the application pool. Injected in tests. */
  readonly pool?: () => Promise<AgentToolSqlPool>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clip(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  return value.length > max ? value.slice(0, max) : value;
}

function requireText(value: string, max: number, field: string): string {
  const clipped = clip(value, max);
  if (clipped === null || clipped.length === 0) {
    throw new Error(`agent tool sink: ${field} must not be empty`);
  }
  return clipped;
}

/**
 * Tenant ids are GUIDs everywhere else in the app. Anything else is a caller bug: refuse it rather
 * than silently writing a row with no tenant, which would hide the call from tenant-scoped reads.
 */
function requireUuid(value: string, field: string): string {
  if (!UUID_RE.test(value)) {
    throw new Error(`agent tool sink: ${field} must be a GUID`);
  }
  return value;
}

const AUDIT_INSERT = `
INSERT INTO dbo.TblAgentToolAudit
  (AuditId, ContractVersion, CatalogVersion, CreatedAtUtc, ToolName, Status, HttpStatus,
   ErrorCode, ArgsHash, DurationMs, UserId, TenantId, BranchId, RequestId)
VALUES
  (@auditId, @contractVersion, @catalogVersion, @createdAtUtc, @toolName, @status, @httpStatus,
   @errorCode, @argsHash, @durationMs, @userId, @tenantId, @branchId, @requestId)`;

/**
 * Same row plus the caller columns from migration 031. Used only once the columns exist, so a
 * deployment that lands before the migration keeps writing rows instead of failing every insert.
 */
const AUDIT_INSERT_WITH_ACTOR = `
INSERT INTO dbo.TblAgentToolAudit
  (AuditId, ContractVersion, CatalogVersion, CreatedAtUtc, ToolName, Status, HttpStatus,
   ErrorCode, ArgsHash, DurationMs, UserId, TenantId, BranchId, RequestId, Actor, ActorRef)
VALUES
  (@auditId, @contractVersion, @catalogVersion, @createdAtUtc, @toolName, @status, @httpStatus,
   @errorCode, @argsHash, @durationMs, @userId, @tenantId, @branchId, @requestId, @actor, @actorRef)`;

const ACTOR_COLUMN_PROBE = `
SELECT 1 AS present
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = 'TblAgentToolAudit' AND COLUMN_NAME = 'Actor'`;

/**
 * Until the caller columns exist, a service call still must not read as a staff call. The row keeps
 * `UserId` as the identity the route ran as, and the request id carries the actor prefix so the
 * trail says who asked. Once migration 031 is applied the prefix disappears on its own.
 */
function auditRequestId(entry: AgentToolAuditEntry, withActorColumns: boolean): string | null {
  const base = clip(entry.requestId, 128);
  const actor = entry.actor ?? 'staff';
  if (withActorColumns || actor === 'staff') return base;
  const marker = `instinct:${entry.actorRef ?? 'unknown'}`;
  return clip(base ? `${marker}:${base}` : marker, 128);
}

const ESCALATION_INSERT = `
INSERT INTO dbo.TblBotEscalation
  (EscalationId, ContractVersion, CreatedAtUtc, Reason, Tag, Requested, Refusal, Screen,
   UserId, TenantId, BranchId, TurnId, RequestId, Attempted, TicketRef, Status)
VALUES
  (@escalationId, @contractVersion, @createdAtUtc, @reason, @tag, @requested, @refusal, @screen,
   @userId, @tenantId, @branchId, @turnId, @requestId, @attempted, @ticketRef, @status)`;

function defaultPool(): Promise<AgentToolSqlPool> {
  return getPool() as unknown as Promise<AgentToolSqlPool>;
}

/** One row per tool call in `dbo.TblAgentToolAudit`. */
export function createSqlAuditSink(deps: AgentToolSqlSinkDeps = {}): AgentToolAuditSink {
  const pool = deps.pool ?? defaultPool;
  /** Resolved once per sink: whether migration 031's caller columns are present. */
  let actorColumns: boolean | null = null;

  const hasActorColumns = async (connection: AgentToolSqlPool): Promise<boolean> => {
    if (actorColumns !== null) return actorColumns;
    try {
      const result = (await connection.request().query(ACTOR_COLUMN_PROBE)) as {
        recordset?: Array<Record<string, unknown>>;
      };
      actorColumns = Array.isArray(result?.recordset) && result.recordset.length > 0;
    } catch {
      actorColumns = false;
    }
    if (!actorColumns) {
      console.warn(
        'agent_tool_audit_actor_columns_missing: apply migration 031-agent-tool-actor to record the caller',
      );
    }
    return actorColumns;
  };

  return async (entry: AgentToolAuditEntry) => {
    const connection = await pool();
    const withActorColumns = await hasActorColumns(connection);
    const request = connection
      .request()
      .input('auditId', sql.UniqueIdentifier, entry.auditId)
      .input('contractVersion', sql.Int, entry.contractVersion)
      .input('catalogVersion', sql.Int, entry.catalogVersion)
      .input('createdAtUtc', sql.DateTime2(3), new Date(entry.at))
      .input('toolName', sql.VarChar(64), requireText(entry.tool, 64, 'tool'))
      .input('status', sql.VarChar(16), requireText(entry.status, 16, 'status'))
      .input('httpStatus', sql.SmallInt, entry.httpStatus)
      .input('errorCode', sql.VarChar(64), clip(entry.errorCode, 64))
      .input('argsHash', sql.Char(64), entry.argsHash)
      .input('durationMs', sql.Int, entry.durationMs)
      .input('userId', sql.Int, entry.userId)
      .input('tenantId', sql.UniqueIdentifier, entry.tenantId === null ? null : requireUuid(entry.tenantId, 'tenantId'))
      .input('branchId', sql.Int, entry.branchId)
      .input('requestId', sql.VarChar(128), auditRequestId(entry, withActorColumns));

    if (withActorColumns) {
      request
        .input('actor', sql.VarChar(16), requireText(entry.actor ?? 'staff', 16, 'actor'))
        .input('actorRef', sql.VarChar(64), clip(entry.actorRef ?? null, 64))
        .query(AUDIT_INSERT_WITH_ACTOR);
      return;
    }
    request.query(AUDIT_INSERT);
  };
}

/** One row per escalation in `dbo.TblBotEscalation`. */
export function createSqlEscalationSink(deps: AgentToolSqlSinkDeps = {}): AgentEscalationSink {
  const pool = deps.pool ?? defaultPool;
  return async (record: AgentEscalation) => {
    const connection = await pool();
    await connection
      .request()
      .input('escalationId', sql.UniqueIdentifier, record.escalationId)
      .input('contractVersion', sql.Int, record.contractVersion)
      .input('createdAtUtc', sql.DateTime2(3), new Date(record.at))
      .input('reason', sql.VarChar(32), requireText(record.reason, 32, 'reason'))
      .input('tag', sql.NVarChar(256), requireText(record.tag, 256, 'tag'))
      .input('requested', sql.NVarChar(512), clip(record.requested, 512))
      .input('refusal', sql.NVarChar(1000), clip(record.refusal, 1000))
      .input('screen', sql.NVarChar(200), clip(record.screen, 200))
      .input('userId', sql.Int, record.session.userId)
      .input(
        'tenantId',
        sql.UniqueIdentifier,
        record.session.tenantId === null ? null : requireUuid(record.session.tenantId, 'tenantId'),
      )
      .input('branchId', sql.Int, record.session.branchId)
      .input('turnId', sql.VarChar(64), clip(record.turnId, 64))
      .input('requestId', sql.VarChar(128), clip(record.requestId, 128))
      .input(
        'attempted',
        sql.NVarChar(sql.MAX),
        JSON.stringify(
          record.attempted.map((step) => ({
            tool: step.tool,
            code: step.code,
            httpStatus: step.httpStatus,
          })),
        ),
      )
      .input('ticketRef', sql.VarChar(64), clip(record.ticketRef, 64))
      .input('status', sql.VarChar(24), 'open')
      .query(ESCALATION_INSERT);
  };
}
