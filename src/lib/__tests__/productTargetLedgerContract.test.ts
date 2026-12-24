import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMP_LEDGER_ENTRY_REASONS, EMP_LEDGER_TARGET_CREDIT_REASONS } from '@/lib/types/employee-ledger';
describe('separate product target ledger contract',()=>{
  it('supports typed credit and reversal without treating them as ordinary target',()=>{
    expect(EMP_LEDGER_ENTRY_REASONS).toContain('product_target');
    expect(EMP_LEDGER_ENTRY_REASONS).toContain('product_target_reversal');
    expect(EMP_LEDGER_TARGET_CREDIT_REASONS).not.toContain('product_target');
  });
  it('requires transaction, default-off flags and exact source/ledger links',()=>{
    const path='src/lib/services/productTargetLedgerService.ts';
    expect(existsSync(path)).toBe(true);
    const source=readFileSync(path,'utf8');
    expect(source).toContain('PRODUCT_TARGET_LEDGER_ENABLED');
    expect(source).toContain('ProductTargetLedgerPosting');
    expect(source).toContain('ProductTargetEarning');
    expect(source).toContain('ProductTargetEarningReversalProof');
    expect(source).toContain('sp_getapplock');
    expect(source).not.toMatch(/(?:INSERT(?:\s+INTO)?|UPDATE|DELETE(?:\s+FROM)?)\s+(?:\[?dbo\]?\.)?\[?TblCashMove\]?/i);
  });
  it('allocation is a separate immutable event, not a second ledger debit',()=>{
    const path='src/lib/services/productTargetPayoutAllocationService.ts';
    expect(existsSync(path)).toBe(true);
    const source=readFileSync(path,'utf8');
    expect(source).toContain('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED');
    expect(source).toContain('ProductTargetPayoutAllocation');
    expect(source).not.toMatch(/(?:INSERT(?:\s+INTO)?|UPDATE|DELETE(?:\s+FROM)?)\s+(?:\[?dbo\]?\.)?\[?TblEmpLedgerEntry\]?/i);
    expect(source).not.toMatch(/(?:INSERT(?:\s+INTO)?|UPDATE|DELETE(?:\s+FROM)?)\s+(?:\[?dbo\]?\.)?\[?TblCashMove\]?/i);
  });
});
