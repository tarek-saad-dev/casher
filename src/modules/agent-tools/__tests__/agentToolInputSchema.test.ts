import { describe, expect, it } from 'vitest';
import { findAgentTool } from '../catalog';
import { resolveAgentToolPath, validateAgentToolInput } from '../inputSchema';

function tool(name: string) {
  const definition = findAgentTool(name);
  if (!definition) throw new Error(`missing tool ${name}`);
  return definition;
}

describe('agent tool input validation', () => {
  it('accepts a call with no declared input', () => {
    const result = validateAgentToolInput(tool('admin_branches_list'), {});
    expect(result).toEqual({ ok: true, query: {}, pathParams: {} });
  });

  it('rejects unknown keys instead of forwarding them', () => {
    const result = validateAgentToolInput(tool('admin_branches_list'), { branchId: 4 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toContain('unknown input: branchId');
  });

  it('rejects a missing required path parameter', () => {
    const result = validateAgentToolInput(tool('admin_branch_readiness'), {});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toContain('id is required');
  });

  it('normalises integers', () => {
    const result = validateAgentToolInput(tool('admin_branch_readiness'), { id: '007' });
    expect(result).toEqual({ ok: true, query: {}, pathParams: { id: '7' } });
  });

  it('rejects a non-integer and an out-of-range integer', () => {
    expect(validateAgentToolInput(tool('admin_branch_readiness'), { id: '4.2' }).ok).toBe(false);
    expect(validateAgentToolInput(tool('admin_branch_readiness'), { id: 0 }).ok).toBe(false);
  });

  it('rejects an impossible calendar date', () => {
    const result = validateAgentToolInput(tool('treasury_period_summary'), {
      dateFrom: '2026-02-30',
      dateTo: '2026-03-01',
    });
    expect(result.ok).toBe(false);
  });

  it('requires both range bounds', () => {
    const result = validateAgentToolInput(tool('treasury_period_summary'), { dateFrom: '2026-02-01' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toContain('dateTo is required');
  });

  it('matches enums case-insensitively and returns the canonical value', () => {
    const result = validateAgentToolInput(tool('admin_full_day_report'), { scope: 'ALL' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.query.scope).toBe('all');
  });

  it('rejects an enum value the route does not understand', () => {
    const result = validateAgentToolInput(tool('admin_full_day_report'), { scope: 'everything' });
    expect(result.ok).toBe(false);
  });

  it('rejects control characters in free text', () => {
    const result = validateAgentToolInput(tool('admin_approvals_list'), { status: 'open\nclosed' });
    expect(result.ok).toBe(false);
  });

  it('fills path parameters into the route path', () => {
    expect(resolveAgentToolPath(tool('admin_branch_readiness'), { id: '12' })).toBe(
      '/api/admin/branches/12/readiness',
    );
  });
});
