import { readFileSync, existsSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
describe('exact historical deduction correction',()=>{
  it('requires a signed preview and separately gated apply route',()=>{
    const route='src/app/api/admin/hr/employee-ledger/correction-47302/route.ts';
    expect(existsSync(route)).toBe(true);
    const source=readFileSync(route,'utf8');
    expect(source).toContain('requirePageAccess');
    expect(source).toContain('HISTORICAL_DEDUCTION_47302_APPLY_ENABLED');
    expect(source).toContain('expectedFingerprint');
  });
  it('records an immutable correction event without writing treasury movements',()=>{
    const path='src/lib/services/historicalDeduction47302Correction.ts';
    expect(existsSync(path)).toBe(true);
    const source=readFileSync(path,'utf8');
    expect(source).toContain('HistoricalDeduction47302CorrectionEvent');
    expect(source).toContain('sp_getapplock');
    expect(source).toContain('SERIALIZABLE');
    expect(source).toContain('HISTORICAL_DEDUCTION_47302_APPROVED_PREVIEW_SHA256');
    expect(source).toContain('HISTORICAL_DEDUCTION_47302_APPROVAL_EXPIRES_AT');
    expect(source).not.toMatch(/(?:INSERT(?:\s+INTO)?|UPDATE|DELETE(?:\s+FROM)?)\s+(?:\[?dbo\]?\.)?\[?TblCashMove\]?/i);
  });
  it('does not depend on SQL JSON table functions unavailable on legacy compatibility levels',()=>{
    const source=readFileSync('src/lib/services/historicalDeduction47302Correction.ts','utf8');
    expect(source).not.toMatch(/\bOPENJSON\s*\(/i);
  });
  it('prevents advance sync from resurrecting a verified typed deduction or guessing an ambiguous one',()=>{
    const sync=readFileSync('src/lib/services/employeeLedgerSyncService.ts','utf8');
    expect(sync).toContain('TypedDeductionCount');
    expect(sync).toContain('ExactDeductionCount');
    expect(sync).toContain('typed deduction link is ambiguous');
  });
});
