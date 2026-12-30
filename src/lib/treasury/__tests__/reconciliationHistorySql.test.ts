import { describe, expect, it } from 'vitest';
import { buildReconciliationHistorySql, readReconciliationHistoryColumns, validateReconciliationHistoryFilter } from '../reconciliationHistorySql';

const required = ['ID','NewDay','ShiftMoveID','PaymentMethodID','SystemAmount','CountedAmount','Notes','ClosedByUserID'];

describe('legacy reconciliation history is safe and scope-preserving', () => {
  it('does not reference optional absent columns, derives variance, and preserves requested day and signed branch', () => {
    const schema=readReconciliationHistoryColumns(required.map(name=>({name})));
    const query=buildReconciliationHistorySql(schema,{newDay:'2026-12-29',shiftMoveId:null});
    expect(query).not.toContain('r.ClosedAt');
    expect(query).not.toContain('r.VarianceAmount');
    expect(query).not.toContain('r.IsActive');
    expect(query).not.toContain('r.BranchID');
    expect(query).toContain('(r.CountedAmount - r.SystemAmount) AS VarianceAmount');
    expect(query).toContain('CAST(NULL AS datetime2) AS ClosedAt');
    expect(query).toContain('nd.BranchID = @branchId');
    expect(query).toContain('nd.NewDay = @newDay');
    expect(query).toContain('r.NewDay = nd.ID');
    expect(query).toContain('sm.BranchID = nd.BranchID AND sm.BusinessDayID = nd.ID');
    expect(query).toContain('AS InvalidShiftLink');
    expect(query).toContain('l.TenantId = @tenantId');
    expect(query).toContain('AS InvalidTenantLink');
    expect(query).toContain('ORDER BY nd.NewDay DESC, r.ID DESC');
  });

  it('honors real optional timestamp, branch and active columns only if discovered', () => {
    const schema=readReconciliationHistoryColumns([...required,'ClosedAt','BranchID','IsActive'].map(name=>({name})));
    const query=buildReconciliationHistorySql(schema,{newDay:null,shiftMoveId:17});
    expect(query).toContain('r.ClosedAt AS ClosedAt');
    expect(query).toContain('r.IsActive = 1');
    expect(query).toContain('(r.BranchID IS NULL OR r.BranchID = nd.BranchID)');
    expect(query).toContain('r.ShiftMoveID = @shiftMoveId');
    expect(query).not.toContain('nd.NewDay = @newDay');
    expect(query).toContain('ORDER BY r.ClosedAt DESC, nd.NewDay DESC, r.ID DESC');
  });

  it('fails closed if reconciliation table metadata is missing or incomplete', () => {
    expect(()=>readReconciliationHistoryColumns([])).toThrow('Treasury reconciliation schema unavailable');
    expect(()=>readReconciliationHistoryColumns(required.slice(1).map(name=>({name})))).toThrow('Treasury reconciliation schema unavailable');
  });

  it.each(['2026-02-29','2026-12-32','2026-12','garbage','2026-12-29T00:00:00Z',''])('rejects invalid supplied date %s', newDay => {
    expect(validateReconciliationHistoryFilter(new URLSearchParams({newDay}))).toBeNull();
  });

  it.each(['0','-1','17x','1.2','9007199254740992',''])('rejects invalid supplied shift %s', shiftMoveId => {
    expect(validateReconciliationHistoryFilter(new URLSearchParams({shiftMoveId}))).toBeNull();
  });

  it('keeps omission distinct from invalid/duplicate filters', () => {
    expect(validateReconciliationHistoryFilter(new URLSearchParams())).toEqual({newDay:null,shiftMoveId:null});
    expect(validateReconciliationHistoryFilter(new URLSearchParams('newDay=2026-12-29&newDay=2026-12-28'))).toBeNull();
    expect(validateReconciliationHistoryFilter(new URLSearchParams('newDay=2026-12-29&shiftMoveId=17'))).toEqual({newDay:'2026-12-29',shiftMoveId:17});
  });
});