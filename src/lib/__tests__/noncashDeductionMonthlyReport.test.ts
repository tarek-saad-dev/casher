import { readFileSync } from 'node:fs';
import {describe,expect,it} from 'vitest';
const api=readFileSync('src/app/api/deductions/monthly-summary/route.ts','utf8');
const widget=readFileSync('src/components/deductions/MonthlySummary.tsx','utf8');
const report=readFileSync('src/app/reports/deductions/monthly/page.tsx','utf8');
describe('monthly deduction summary separation',()=>{
  it('returns a separately scoped ledger-only aggregate in the API',()=>{
    expect(api).toContain('noncashSummary');
    expect(api).toContain('l.CashMoveID IS NULL');
    expect(api).toContain("l.RefType LIKE N'NoncashDeduction:%'");
    expect(api).toContain("l.EntryDirection = N'debit'");
    expect(api).toContain('l.IsVoided = 0');
    expect(api).toContain('l.PayrollMonth = @targetMonth');
    expect(api).toContain('e.TenantId = @tenantId');
    expect(api).toContain('l.BranchID IN');
  });
  it('labels legacy source separately in both views without combining amounts',()=>{
    for(const view of [widget,report]){
      expect(view).toContain('noncashSummary');
      expect(view).toContain('خصومات دفترية مؤكدة');
      expect(view).toContain('حركات خزنة قديمة');
    }
  });
});
