import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/app/api/deductions/route.ts', 'utf8');
const ui = readFileSync('src/app/deductions/page.tsx', 'utf8');

describe('deductions route no longer manufactures treasury transactions', () => {
  it('does not write synthetic treasury movements or use a payment method', () => {
    expect(source).not.toContain('INSERT INTO [dbo].[TblCashMove]');
    expect(source).not.toContain('ensureTenantFinanceCategory');
    expect(source).not.toContain('syncAdvanceLedgerForDeductionCashMove');
  });
  it('routes mutations to the authorized noncash ledger service', () => {
    expect(source).toContain('mutateNoncashDeduction');
    expect(source).toContain('requirePageAccess');
    expect(source).toContain('idempotency-key');
  });
  it('does not send edits or deletes to cash expense endpoints', () => {
    expect(ui).not.toContain('/api/expenses/');
    expect(ui).not.toContain('EditDeductionModal');
    expect(ui).not.toContain('DeductionReceiptPopup');
    expect(ui).toContain('بدون حركة خزنة');
  });
});

describe('canonical offset is historical-only, not selectable for manual income',()=>{
  it('denies new income and edits into the reserved canonical offset category',()=>{
    const create=readFileSync('src/apps/treasury/application/createIncome.ts','utf8');
    const update=readFileSync('src/lib/actions/incomeActions.ts','utf8');
    expect(create).toContain("N'معادلة'");
    expect(update).toContain("N'معادلة'");
  });
  it('keeps historical category filter separate from manual selection',()=>{
    const meta=readFileSync('src/app/api/incomes/meta/route.ts','utf8');
    const userPage=readFileSync('src/app/income/new/page.tsx','utf8');
    expect(meta).toContain('historicalDeductionCategories');
    expect(userPage).toContain('historicalDeductionCategories');
    expect(userPage).toContain('معادلة تاريخية — للمراجعة فقط');
  });
});
