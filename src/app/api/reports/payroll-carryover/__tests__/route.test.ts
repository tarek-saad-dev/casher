import { beforeEach,describe,expect,it,vi } from 'vitest';
import { NextRequest,NextResponse } from 'next/server';
const f=vi.hoisted(()=>({auth:vi.fn(),scope:vi.fn(),pool:vi.fn(),input:vi.fn(),query:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/api-auth',()=>({requirePageAccess:f.auth,isAuthResult:(x:unknown)=>Boolean(x&&typeof x==='object'&&'tenantId' in x)}));
vi.mock('@/lib/branch',()=>({resolveReportBranchScope:f.scope,isReportBranchScope:(x:unknown)=>Boolean(x&&typeof x==='object'&&'mode' in x)}));
vi.mock('@/lib/db',()=>({getPool:f.pool,sql:{UniqueIdentifier:'uuid',Int:'int',Date:'date',NVarChar:()=> 'nvarchar'}}));
import { GET } from '../route';
const auth={tenantId:'tenant-a',userId:1};
const ref='MonthCarryover:12345678-1234-1234-1234-123456789abc';
const request=(direction='debit',from='2026-11-01',to='2026-11-30')=>new NextRequest('http://localhost/api/reports/payroll-carryover?'+new URLSearchParams({direction,from,to}));
describe('carryover report route',()=>{
 beforeEach(()=>{
  vi.resetAllMocks();
  f.auth.mockResolvedValue(auth);f.scope.mockResolvedValue({mode:'single',branchId:9});
  f.input.mockReturnThis();f.pool.mockResolvedValue({request:()=>({input:f.input,query:f.query})});
  f.query.mockResolvedValue({recordset:[{ID:1,EmpName:'Test',BranchName:'Branch',EntryDate:'2026-11-30',Amount:100,EntryDirection:'debit',RefType:ref}]});
 });
 it('requires both the report and HR ACL, filters tenant and branch, and performs a read-only query',async()=>{
  const r=await GET(request());
  expect(r.status).toBe(200);
  expect((await r.json()).total).toBe(100);
  expect(f.auth.mock.calls).toEqual([['/reports/expenses/monthly'],['/admin/hr']]);
  expect(f.input).toHaveBeenCalledWith('tenant','uuid','tenant-a');
  expect(f.input).toHaveBeenCalledWith('branch','int',9);
  expect(f.input).toHaveBeenCalledWith('direction','nvarchar','debit');
  const query=f.query.mock.calls[0][0];
  expect(query).toContain('l.CashMoveID IS NULL');
  expect(query).toContain('l.IsVoided=0');
  expect(query).toContain('e.TenantId=@tenant');
  expect(query).not.toMatch(/\b(INSERT|UPDATE|DELETE|TblCashMove)\b/i);
 });
 it('uses revenue ACL for incoming and refuses missing HR access before SQL',async()=>{
  f.auth.mockResolvedValueOnce(auth).mockResolvedValueOnce(NextResponse.json({error:'denied'},{status:403}));
  expect((await GET(request('credit'))).status).toBe(403);
  expect(f.auth.mock.calls[0][0]).toBe('/income-review/all-revenue');
  expect(f.pool).not.toHaveBeenCalled();
 });
 it('rejects unauthorized branch and mismatched tenant before SQL',async()=>{
  f.scope.mockResolvedValueOnce(NextResponse.json({error:'denied'},{status:403}));
  expect((await GET(request())).status).toBe(403);
  f.auth.mockResolvedValueOnce(auth).mockResolvedValueOnce({...auth,tenantId:'other'});
  expect((await GET(request())).status).toBe(403);
  expect(f.pool).not.toHaveBeenCalled();
 });
 it('rejects invalid dates before data access',async()=>{
  expect((await GET(request('debit','2026-02-30'))).status).toBe(400);
  expect(f.pool).not.toHaveBeenCalled();
 });
});
