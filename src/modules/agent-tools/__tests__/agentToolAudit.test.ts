import { describe, expect, it } from 'vitest';
import { buildAuditEntry, canonicalJson, hashAgentToolArgs } from '../audit';

const caller = { userId: 12, tenantId: 'tenant-1', branchId: 3 };

describe('agent tool audit line', () => {
  it('canonicalises object keys at every depth', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } })).toBe(
      '{"a":{"c":[3,{"e":5,"f":4}],"d":2},"b":1}',
    );
  });

  it('hashes equal arguments equally and different arguments differently', () => {
    const first = hashAgentToolArgs({ date: '2026-12-21', branchId: 3 });
    const reordered = hashAgentToolArgs({ branchId: 3, date: '2026-12-21' });
    const other = hashAgentToolArgs({ date: '2026-12-22', branchId: 3 });
    expect(first).toBe(reordered);
    expect(first).not.toBe(other);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });

  it('records who, what, tenant, branch and time without the argument values', () => {
    const entry = buildAuditEntry({
      tool: 'admin_hr_employee_ledger',
      caller,
      args: { empId: 41, branchId: 'all' },
      status: 'success',
      httpStatus: 200,
      durationMs: 12.6,
      requestId: 'req-9',
      at: '2026-12-21T01:00:00.000Z',
    });
    expect(entry).toMatchObject({
      tool: 'admin_hr_employee_ledger',
      userId: 12,
      tenantId: 'tenant-1',
      branchId: 3,
      status: 'success',
      httpStatus: 200,
      durationMs: 13,
      requestId: 'req-9',
      at: '2026-12-21T01:00:00.000Z',
    });
    expect(entry.auditId).toMatch(/^[0-9a-f-]{36}$/);
    const serialised = JSON.stringify(entry);
    expect(serialised).not.toContain('"empId"');
    // Not a substring check: the audit id is a random UUID, so a digit pair can appear by chance.
    expect(Object.values(entry)).not.toContain(41);
    expect(Object.values(entry)).not.toContain('41');
  });

  it('never reports a negative duration', () => {
    const entry = buildAuditEntry({
      tool: 'admin_branches_list',
      caller: { userId: null, tenantId: null, branchId: null },
      args: {},
      status: 'denied',
      durationMs: -5,
    });
    expect(entry.durationMs).toBe(0);
    expect(entry.httpStatus).toBeNull();
    expect(entry.errorCode).toBeNull();
  });
});
