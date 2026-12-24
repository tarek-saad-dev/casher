import { describe, expect, it } from 'vitest';
import { splitReceiptDiagnosticSql } from '../splitReceiptDiagnostic';

describe('legacy split candidate reader', () => {
  it.each([0, -1, 1.5, 21])('rejects out-of-contract receipt count %s', n => {
    expect(() => splitReceiptDiagnosticSql(n)).toThrow();
  });
  it('uses scoped parameter slots and separates typed sale from likely opposite legs', () => {
    const sql = splitReceiptDiagnosticSql(2);
    expect(sql).toContain('r.ID IN (@receipt0,@receipt1)');
    expect(sql).toContain('pm.TenantId=@tenantId');
    expect(sql).toContain('c.invID=h.invID AND c.invType=h.invType');
    expect(sql).toContain('p.invID=h.invID AND p.invType=h.invType');
    expect(sql).toContain('headers.matches=1');
    expect(sql).toContain('legs.outgoingCount=1');
    expect(sql).toContain('legs.reversalCount');
    expect(sql).not.toMatch(/(?:UPDATE|INSERT|DELETE) dbo\.|AS (?:Notes|Name|ClientID|EmpID)/i);
  });
});
