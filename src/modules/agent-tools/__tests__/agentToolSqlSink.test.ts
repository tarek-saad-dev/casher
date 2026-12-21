import { describe, expect, it, vi } from 'vitest';

const loggerCalls = vi.hoisted(() => [] as { level: string; event: string; fields: unknown }[]);

vi.mock('@/lib/observability/logger', () => {
  const record = (level: string) => (event: string, fields?: unknown) => {
    loggerCalls.push({ level, event, fields });
  };
  return {
    createLogger: () => ({
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
    }),
  };
});

import {
  AGENT_TOOL_AUDIT_CONTRACT_VERSION,
  buildAuditEntry,
  logAgentToolAudit,
  type AgentToolAuditEntry,
} from '../audit';
import { buildAgentEscalation, logAgentEscalation, type AgentEscalation } from '../escalation';
import { createSqlAuditSink, createSqlEscalationSink } from '../sqlSinks';
import {
  AGENT_TOOL_AUDIT_SINK_ENV,
  AGENT_TOOL_ESCALATION_SINK_ENV,
  agentToolSinkKind,
  selectAgentToolAuditSink,
  selectAgentToolEscalationSink,
} from '../sinkConfig';
import { finalizeAgentToolCall } from '../execute';

const TENANT = '8f14e45f-ceea-467a-9a3c-1b2f0b7e5d11';

type Recorded = { statement: string; params: Record<string, unknown> };

function recordingPool(options: { actorColumns?: boolean } = {}) {
  const queries: Recorded[] = [];
  const pool = {
    request() {
      const params: Record<string, unknown> = {};
      const request = {
        input(name: string, _type: unknown, value: unknown) {
          params[name] = value;
          return request;
        },
        async query(statement: string) {
          // The sink asks once whether migration 031's caller columns are present.
          if (statement.includes('INFORMATION_SCHEMA.COLUMNS')) {
            return { recordset: options.actorColumns === false ? [] : [{ present: 1 }] };
          }
          queries.push({ statement, params: { ...params } });
          return { rowsAffected: [1] };
        },
      };
      return request;
    },
  };
  return { pool, queries };
}

function auditEntry(overrides: Partial<AgentToolAuditEntry> = {}): AgentToolAuditEntry {
  return {
    ...buildAuditEntry({
      tool: 'admin_branches_list',
      caller: { userId: 12, tenantId: TENANT, branchId: 3 },
      args: { date: '2026-12-21' },
      status: 'success',
      httpStatus: 200,
      durationMs: 11,
      requestId: 'req-1',
      at: '2026-12-21T04:00:00.000Z',
    }),
    ...overrides,
  };
}

function escalationRecord(overrides: Partial<AgentEscalation> = {}): AgentEscalation {
  return {
    ...buildAgentEscalation({
      reason: 'permission_denied',
      requested: 'اعرض لي فروع اليوم',
      attempted: [
        { ok: false, tool: 'admin_branches_list', auditId: 'a-1', status: 403, code: 'BRANCH_OPERATION_FORBIDDEN', message: 'no', durationMs: 4 },
      ],
      refusal: 'غير مصرح',
      screen: '/admin/branches',
      session: { userId: 12, tenantId: TENANT, branchId: 3 },
      turnId: 'turn-1',
      requestId: 'req-1',
      at: '2026-12-21T04:00:00.000Z',
    }),
    ...overrides,
  };
}

describe('sql audit caller columns', () => {
  it('writes the actor and token label when the columns exist', async () => {
    const { pool, queries } = recordingPool();
    const sink = createSqlAuditSink({ pool: async () => pool });
    await sink(auditEntry({ actor: 'instinct', actorRef: 'Instinct Telegram' }));

    expect(queries).toHaveLength(1);
    expect(queries[0]!.statement).toContain('Actor, ActorRef');
    expect(queries[0]!.params).toMatchObject({ actor: 'instinct', actorRef: 'Instinct Telegram', requestId: 'req-1' });
  });

  it('marks the request id as instinct while the columns are missing, so the row is not read as staff', async () => {
    const { pool, queries } = recordingPool({ actorColumns: false });
    const sink = createSqlAuditSink({ pool: async () => pool });
    await sink(auditEntry({ actor: 'instinct', actorRef: 'Instinct Telegram' }));

    expect(queries).toHaveLength(1);
    expect(queries[0]!.statement).not.toContain('Actor, ActorRef');
    expect(queries[0]!.params.requestId).toBe('instinct:Instinct Telegram:req-1');
  });

  it('leaves a staff row untouched', async () => {
    const { pool, queries } = recordingPool({ actorColumns: false });
    const sink = createSqlAuditSink({ pool: async () => pool });
    await sink(auditEntry());

    expect(queries[0]!.params.requestId).toBe('req-1');
  });
});

describe('sql audit sink', () => {
  it('writes one row per tool call into TblAgentToolAudit with the contract fields', async () => {
    const { pool, queries } = recordingPool();
    const sink = createSqlAuditSink({ pool: async () => pool });
    const entry = auditEntry();
    await sink(entry);

    expect(queries).toHaveLength(1);
    const [written] = queries;
    expect(written.statement).toContain('INSERT INTO dbo.TblAgentToolAudit');
    expect(written.params).toMatchObject({
      auditId: entry.auditId,
      contractVersion: AGENT_TOOL_AUDIT_CONTRACT_VERSION,
      catalogVersion: entry.catalogVersion,
      toolName: 'admin_branches_list',
      status: 'success',
      httpStatus: 200,
      errorCode: null,
      argsHash: entry.argsHash,
      durationMs: 11,
      userId: 12,
      tenantId: TENANT,
      branchId: 3,
      requestId: 'req-1',
    });
    expect(written.params.createdAtUtc).toBeInstanceOf(Date);
    expect((written.params.createdAtUtc as Date).toISOString()).toBe('2026-12-21T04:00:00.000Z');
  });

  it('never writes argument values, only the hash', async () => {
    const { pool, queries } = recordingPool();
    const sink = createSqlAuditSink({ pool: async () => pool });
    const entry = buildAuditEntry({
      tool: 'admin_hr_employee_ledger',
      caller: { userId: 12, tenantId: TENANT, branchId: 3 },
      args: { search: 'SECRET-CUSTOMER-NAME', amount: 987654 },
      status: 'success',
      httpStatus: 200,
      durationMs: 5,
      at: '2026-12-21T04:00:00.000Z',
    });
    await sink(entry);

    const serialised = JSON.stringify(queries[0].params);
    expect(serialised).not.toContain('SECRET-CUSTOMER-NAME');
    expect(serialised).not.toContain('987654');
    expect(serialised).toContain(entry.argsHash);
  });

  it('clips a long request id and error code to their column widths instead of failing the insert', async () => {
    const { pool, queries } = recordingPool();
    const sink = createSqlAuditSink({ pool: async () => pool });
    await sink(auditEntry({ requestId: 'r'.repeat(300), errorCode: 'E'.repeat(200) }));

    expect((queries[0].params.requestId as string).length).toBe(128);
    expect((queries[0].params.errorCode as string).length).toBe(64);
  });

  it('refuses a tenant id that is not a GUID rather than hiding the row from tenant reads', async () => {
    const { pool } = recordingPool();
    const sink = createSqlAuditSink({ pool: async () => pool });
    await expect(sink(auditEntry({ tenantId: 'tenant-1' }))).rejects.toThrow(/tenantId must be a GUID/);
  });

  it('keeps a null tenant and null user as nulls', async () => {
    const { pool, queries } = recordingPool();
    const sink = createSqlAuditSink({ pool: async () => pool });
    await sink(auditEntry({ tenantId: null, userId: null, branchId: null }));

    expect(queries[0].params.tenantId).toBeNull();
    expect(queries[0].params.userId).toBeNull();
    expect(queries[0].params.branchId).toBeNull();
  });
});

describe('sql escalation sink', () => {
  it('writes one open row with the attempted calls as valid JSON', async () => {
    const { pool, queries } = recordingPool();
    const sink = createSqlEscalationSink({ pool: async () => pool });
    const record = escalationRecord();
    await sink(record);

    const [written] = queries;
    expect(written.statement).toContain('INSERT INTO dbo.TblBotEscalation');
    expect(written.params).toMatchObject({
      escalationId: record.escalationId,
      contractVersion: record.contractVersion,
      reason: 'permission_denied',
      tag: record.tag,
      requested: 'اعرض لي فروع اليوم',
      refusal: 'غير مصرح',
      screen: '/admin/branches',
      userId: 12,
      tenantId: TENANT,
      branchId: 3,
      turnId: 'turn-1',
      requestId: 'req-1',
      ticketRef: null,
      status: 'open',
    });
    const attempted = JSON.parse(written.params.attempted as string) as unknown[];
    expect(attempted).toEqual([
      { tool: 'admin_branches_list', code: 'BRANCH_OPERATION_FORBIDDEN', httpStatus: 403 },
    ]);
  });

  it('clips the refusal and the tag to their column widths', async () => {
    const { pool, queries } = recordingPool();
    const sink = createSqlEscalationSink({ pool: async () => pool });
    await sink(escalationRecord({ refusal: 'x'.repeat(4000), tag: 't'.repeat(400) }));

    expect((queries[0].params.refusal as string).length).toBe(1000);
    expect((queries[0].params.tag as string).length).toBe(256);
  });

  it('surfaces a pool failure so the caller decides what to do with it', async () => {
    const sink = createSqlEscalationSink({
      pool: async () => {
        throw new Error('pool unavailable');
      },
    });
    await expect(sink(escalationRecord())).rejects.toThrow('pool unavailable');
  });
});

describe('sink selection', () => {
  /** The repo's ProcessEnv type requires NODE_ENV, so every fixture carries it. */
  const env = (values: Record<string, string>): NodeJS.ProcessEnv => ({ NODE_ENV: 'test', ...values });
  const on = env({ AGENT_TOOLS_P1: 'true' });
  const auditSqlOnly = env({ [AGENT_TOOL_AUDIT_SINK_ENV]: 'sql' });
  const escalationSqlOnly = env({ [AGENT_TOOL_ESCALATION_SINK_ENV]: 'sql' });

  it('treats anything but sql as the log sink', () => {
    expect(agentToolSinkKind(undefined)).toBe('log');
    expect(agentToolSinkKind('')).toBe('log');
    expect(agentToolSinkKind(' SQL ')).toBe('sql');
    expect(agentToolSinkKind('postgres')).toBe('log');
  });

  it('keeps the log sink when the flag is off, whatever the sink variable says', () => {
    expect(selectAgentToolAuditSink(auditSqlOnly)).toBe(logAgentToolAudit);
    expect(selectAgentToolEscalationSink(escalationSqlOnly)).toBe(logAgentEscalation);
  });

  it('selects the SQL sink only with the flag on and the variable set to sql', () => {
    const audit = selectAgentToolAuditSink(env({ AGENT_TOOLS_P1: 'true', [AGENT_TOOL_AUDIT_SINK_ENV]: 'sql' }));
    const escalation = selectAgentToolEscalationSink(
      env({ AGENT_TOOLS_P1: 'true', [AGENT_TOOL_ESCALATION_SINK_ENV]: 'sql' }),
    );
    expect(audit).not.toBe(logAgentToolAudit);
    expect(escalation).not.toBe(logAgentEscalation);
    expect(selectAgentToolAuditSink(on)).toBe(logAgentToolAudit);
    expect(selectAgentToolEscalationSink(on)).toBe(logAgentEscalation);
  });

  it('lets audit and escalation move to SQL independently', () => {
    const auditOnly = env({ AGENT_TOOLS_P1: 'true', [AGENT_TOOL_AUDIT_SINK_ENV]: 'sql' });
    expect(selectAgentToolAuditSink(auditOnly)).not.toBe(logAgentToolAudit);
    expect(selectAgentToolEscalationSink(auditOnly)).toBe(logAgentEscalation);
  });
});

describe('log sinks', () => {
  it('still write the structured lines they always wrote', () => {
    loggerCalls.length = 0;
    logAgentToolAudit(auditEntry());
    logAgentEscalation(escalationRecord());

    expect(loggerCalls.map((call) => call.event)).toEqual(['agent_tool_call', 'agent_escalation']);
    expect(loggerCalls[0].fields).toMatchObject({ tool: 'admin_branches_list', status: 'success' });
  });
});

describe('audit failure policy', () => {
  const failing = async () => {
    throw new Error('sink down');
  };

  function finalizeInput(
    risk: 'read' | 'write',
    audit: (entry: AgentToolAuditEntry) => Promise<void>,
  ) {
    return {
      tool: 'admin_branches_list',
      caller: { userId: 12, userName: 'manager', tenantId: TENANT, branchId: 3 },
      args: { date: '2026-12-21' },
      status: 'success' as const,
      httpStatus: 200,
      code: null,
      message: 'ok',
      data: { rows: 2 },
      durationMs: 9,
      requestId: 'req-1',
      risk,
      audit,
    };
  }

  it('keeps a read result when the audit write fails, and logs the gap', async () => {
    loggerCalls.length = 0;
    const result = await finalizeAgentToolCall(finalizeInput('read', failing));

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ rows: 2 });
    const failure = loggerCalls.find((call) => call.event === 'agent_tool_audit_failed');
    expect(failure?.level).toBe('error');
    expect(failure?.fields).toMatchObject({ tool: 'admin_branches_list', risk: 'read' });
  });

  it('refuses a write when the audit write fails', async () => {
    loggerCalls.length = 0;
    const result = await finalizeAgentToolCall(finalizeInput('write', failing));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('AUDIT_UNAVAILABLE');
      expect(result.status).toBe(503);
    }
    expect(loggerCalls.some((call) => call.event === 'agent_tool_audit_failed')).toBe(true);
  });

  it('returns the result untouched when the audit write succeeds', async () => {
    const written: AgentToolAuditEntry[] = [];
    const result = await finalizeAgentToolCall(
      finalizeInput('read', async (entry) => {
        written.push(entry);
      }),
    );

    expect(result.ok).toBe(true);
    expect(written).toHaveLength(1);
    expect(written[0].status).toBe('success');
  });
});
