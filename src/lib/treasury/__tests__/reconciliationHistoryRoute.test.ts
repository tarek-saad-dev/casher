import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const fixture=vi.hoisted(()=>({
  getPool:vi.fn(),
  requireBranch:vi.fn(),
  query:vi.fn(),
  input:vi.fn(),
  write:vi.fn(),
}));
vi.mock('@/lib/db',()=>({getPool:fixture.getPool}));
vi.mock('mssql',()=>({default:{Int:'Int', Date:'Date', UniqueIdentifier:'UniqueIdentifier'}}));
vi.mock('@/lib/session',()=>({getSession:vi.fn()}));
vi.mock('@/lib/sensitiveActionAudit',()=>({executeAuditedAction:fixture.write,isAuditedActionError:()=>false}));
vi.mock('@/lib/actions/treasuryActions',()=>({closeTreasuryDay:fixture.write}));
vi.mock('@/lib/branch',()=>({
  isActiveBranchContext:(row:{branchId?:number})=>row.branchId!==undefined,
  requireActiveBranchContext:fixture.requireBranch,
}));

import { GET } from '@/app/api/treasury/reconciliation/route';
const columns=['ID','NewDay','ShiftMoveID','PaymentMethodID','SystemAmount','CountedAmount','Notes','ClosedByUserID'];
const call=(query:string)=>GET(new NextRequest('http://localhost/api/treasury/reconciliation?'+query));

describe('GET treasury reconciliation history',()=>{
 beforeEach(()=>{
   vi.clearAllMocks();
   fixture.requireBranch.mockResolvedValue({branchId:1,tenantId:'tenant-a'});
   fixture.getPool.mockResolvedValue({request:()=>{
     const req={input:(...args:unknown[])=>{fixture.input(...args);return req;},query:fixture.query};
     return req;
   }});
   fixture.query.mockReset();
   fixture.query.mockImplementation(async(query:string)=>{
     if(query.includes('sys.columns')) return {recordset:columns.map(name=>({name}))};
     return {recordset:[{ID:12,InvalidShiftLink:0,InvalidTenantLink:0,DayDate:new Date('2026-12-29T00:00:00Z'),ShiftMoveID:null,
         PaymentMethodID:1,PaymentMethod:'Cash',SystemAmount:100,CountedAmount:90,
         VarianceAmount:-10,ClosedByUserID:7,ClosedByUserName:'Manager',ClosedAt:null}]};
   });
 });
 it('queries legacy schema without absent fields; keeps real signed branch/date and returns unknown timestamp as null',async()=>{
   const result=await call('newDay=2026-12-29&branchId=3&expectedBranchId=1');
   expect(result.status).toBe(200);
   expect(fixture.input.mock.calls).toEqual([['branchId','Int',1],['tenantId','UniqueIdentifier','tenant-a'],['newDay','Date','2026-12-29']]);
   const query=fixture.query.mock.calls[1][0];
   expect(query).toContain('nd.NewDay = @newDay');
   expect(query).toContain('nd.BranchID = @branchId');
   expect(query).not.toContain('r.ClosedAt');
   expect(query).not.toContain('r.VarianceAmount');
   expect(await result.json()).toMatchObject({reconciliations:[{id:12,closedAt:null,varianceAmount:-10,systemAmount:100,countedAmount:90}]});
   expect(fixture.write).not.toHaveBeenCalled();
 });

 it('returns only the empty result for a requested day without records, never an unfiltered fallback',async()=>{
   fixture.query.mockResolvedValueOnce({recordset:columns.map(name=>({name}))}).mockResolvedValueOnce({recordset:[]});
   const result=await call('newDay=2026-12-30');
   expect(result.status).toBe(200);
   expect(await result.json()).toEqual({reconciliations:[]});
   expect(fixture.query).toHaveBeenCalledTimes(2);
   expect(fixture.query.mock.calls[1][0]).toContain('nd.NewDay = @newDay');
 });

 it('rejects stale branch, conflicting duplicate day and invalid dates before SQL',async()=>{
   expect((await call('newDay=2026-12-29&expectedBranchId=3')).status).toBe(409);
   expect((await call('newDay=2026-12-29&newDay=2026-12-30')).status).toBe(400);
   expect((await call('newDay=2026-02-30')).status).toBe(400);
   expect(fixture.getPool).not.toHaveBeenCalled();
 });

 it('honors the existing signed-branch access rejection before SQL', async()=>{
   fixture.requireBranch.mockResolvedValue(NextResponse.json({error:'denied'},{status:403}));
   expect((await call('newDay=2026-12-29')).status).toBe(403);
   expect(fixture.getPool).not.toHaveBeenCalled();
 });

 it.each(['InvalidShiftLink','InvalidTenantLink'])('fails closed on %s instead of exposing an invalid record',async marker=>{
   fixture.query.mockResolvedValueOnce({recordset:columns.map(name=>({name}))}).mockResolvedValueOnce({recordset:[{ID:12,InvalidShiftLink:0,InvalidTenantLink:0,[marker]:1}]});
   const result=await call('newDay=2026-12-29');
   expect(result.status).toBe(500);
   expect(await result.json()).not.toHaveProperty('reconciliations');
 });

 it('fails instead of declaring empty history when actual schema is unavailable', async()=>{
   fixture.query.mockResolvedValueOnce({recordset:[]});
   expect((await call('newDay=2026-12-29')).status).toBe(500);
   expect(fixture.query).toHaveBeenCalledTimes(1);
 });
});
