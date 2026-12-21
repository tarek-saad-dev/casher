import { describe, expect, it } from 'vitest';
import {
  AGENT_ESCALATION_CONTRACT_VERSION,
  MAX_ESCALATION_REQUEST_CHARS,
  buildAgentEscalation,
  escalationReasonForResult,
} from '../escalation';
import type { AgentToolCallResult } from '../execute';

const failed = (tool: string, code: string, status = 403, message = 'refused'): AgentToolCallResult => ({
  ok: false,
  tool,
  auditId: 'audit-1',
  status,
  code,
  message,
  durationMs: 1,
});

const succeeded = (tool: string): AgentToolCallResult => ({
  ok: true,
  tool,
  auditId: 'audit-2',
  status: 200,
  data: {},
  durationMs: 1,
});

const session = { userId: 7, tenantId: 'tenant-1', branchId: 3 };

describe('escalation reason mapping', () => {
  it('maps every refusal the executor can produce', () => {
    expect(escalationReasonForResult(failed('t', 'UNKNOWN_TOOL'))).toBe('no_tool');
    expect(escalationReasonForResult(failed('t', 'INVALID_INPUT'))).toBe('invalid_input');
    expect(escalationReasonForResult(failed('t', 'TOOL_CALL_LIMIT', 429))).toBe('turn_limit');
    expect(escalationReasonForResult(failed('t', 'BRANCH_OPERATION_FORBIDDEN'))).toBe('permission_denied');
    expect(escalationReasonForResult(failed('t', 'PAGE_FORBIDDEN'))).toBe('permission_denied');
    expect(escalationReasonForResult(failed('t', 'ROUTE_DENIED'))).toBe('permission_denied');
    expect(escalationReasonForResult(failed('t', 'ROUTE_ERROR', 500))).toBe('route_error');
    expect(escalationReasonForResult(failed('t', 'TOOL_EXECUTION_FAILED', 500))).toBe('route_error');
  });

  it('treats a successful call and a disabled flag as no escalation', () => {
    expect(escalationReasonForResult(succeeded('t'))).toBeNull();
    expect(escalationReasonForResult(failed('t', 'AGENT_TOOLS_DISABLED', 503))).toBeNull();
  });
});

describe('buildAgentEscalation', () => {
  it('records who, what, why and where, with a stable tag', () => {
    const record = buildAgentEscalation({
      reason: 'permission_denied',
      requested: 'اعرض لي حضور اليوم',
      attempted: [succeeded('admin_branches_list'), failed('admin_attendance_list', 'BRANCH_OPERATION_FORBIDDEN')],
      refusal: 'غير مصرح — لا تملك صلاحية تشغيل هذا الفرع',
      screen: '/api/agent/tools/turn',
      session,
      turnId: 'turn-1',
      requestId: 'req-1',
      at: '2026-12-21T02:00:00.000Z',
      escalationId: 'esc-1',
    });
    expect(record).toMatchObject({
      escalationId: 'esc-1',
      contractVersion: AGENT_ESCALATION_CONTRACT_VERSION,
      reason: 'permission_denied',
      requested: 'اعرض لي حضور اليوم',
      refusal: 'غير مصرح — لا تملك صلاحية تشغيل هذا الفرع',
      screen: '/api/agent/tools/turn',
      session,
      turnId: 'turn-1',
      requestId: 'req-1',
      ticketRef: null,
      at: '2026-12-21T02:00:00.000Z',
    });
    expect(record.tag).toBe('permission_denied:admin_branches_list');
    expect(record.attempted).toEqual([
      { tool: 'admin_branches_list', code: null, httpStatus: 200 },
      { tool: 'admin_attendance_list', code: 'BRANCH_OPERATION_FORBIDDEN', httpStatus: 403 },
    ]);
  });

  it('bounds and cleans the requester text', () => {
    const long = `${'ا'.repeat(MAX_ESCALATION_REQUEST_CHARS)}tail`;
    const record = buildAgentEscalation({
      reason: 'no_tool',
      requested: `  needs\n a   tool ${long}  `,
      attempted: [failed('x', 'UNKNOWN_TOOL', 404)],
      refusal: 'Unknown tool: x',
      session,
    });
    expect(record.requested.length).toBe(MAX_ESCALATION_REQUEST_CHARS + 1);
    expect(record.requested.endsWith('…')).toBe(true);
    expect(record.requested).not.toMatch(/[\n\r\t]/);
    expect(record.requested.startsWith('needs a tool')).toBe(true);
  });

  it('uses the screen as the tag focus when no tool was attempted', () => {
    const record = buildAgentEscalation({
      reason: 'unsupported_write',
      requested: 'اقفل اليوم',
      attempted: [],
      refusal: 'no write tool',
      screen: '/admin/day-close',
      session,
    });
    expect(record.tag).toBe('unsupported_write:/admin/day-close');
    expect(record.attempted).toEqual([]);
    expect(record.ticketRef).toBeNull();
  });
});
