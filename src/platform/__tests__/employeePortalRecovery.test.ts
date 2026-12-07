import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { createTemporaryEmployeePassword, employeeCredentialBinding, employeeCredentialCurrent, EMPLOYEE_SESSION_TTL_SECONDS } from '@/lib/employee-portal/credentialBinding';
import { hashPassword, verifyPassword } from '@/lib/auth/passwordHash';

const f=vi.hoisted(()=>({auth:vi.fn(),pool:vi.fn(),query:vi.fn(),params:{} as Record<string,unknown>}));
vi.mock('@/lib/api-auth',()=>({
  requirePageAccess:f.auth,
  isAuthResult:(v:unknown)=>!!v&&typeof v==='object'&&'ok' in v&&v.ok===true,
}));
vi.mock('@/lib/db',()=>({getPool:f.pool,sql:{UniqueIdentifier:0,Int:1,NVarChar:()=>2}}));
import { POST as resetOne } from '@/app/api/admin/hr/employee-portal-accounts/reset-password/route';
import { POST as resetAll } from '@/app/api/admin/hr/employee-portal-accounts/reset-all/route';

const tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const secret='fixture-secret-only-not-a-production-secret';
const expires=1800000000+EMPLOYEE_SESSION_TTL_SECONDS;
const request=(body:unknown,headers:Record<string,string>={})=>new NextRequest('http://localhost/api/admin/hr/employee-portal-accounts/reset-password',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
const valid={empId:42,confirm:'RESET_EMPLOYEE_PASSWORD'};
beforeEach(()=>{
  vi.resetAllMocks();
  f.params={};
  f.auth.mockResolvedValue({ok:true,userLevel:'admin',isSuperAdmin:false,tenantId:tenant});
  f.query.mockResolvedValue({rowsAffected:[1]});
  const req={input:(name:string,_type:unknown,value:unknown)=>{f.params[name]=value;return req;},query:f.query};
  f.pool.mockResolvedValue({request:()=>req});
});
describe('employee recovery credentials',()=>{
  it('generates distinct 24-character high entropy temporary passwords',()=>{
    const values=Array.from({length:100},createTemporaryEmployeePassword);
    expect(new Set(values).size).toBe(100);
    expect(values.every(v=>/^[A-Za-z0-9_-]{24}$/.test(v))).toBe(true);
  });
  it('binds the session to the exact account and hash',()=>{
    const hash='fixture-hash';
    const binding=employeeCredentialBinding(secret,1,hash);
    const v={accountId:1,expires,passwordHash:hash,updatedAt:null,binding};
    expect(employeeCredentialCurrent(v,secret)).toBe(true);
    expect(employeeCredentialCurrent({...v,passwordHash:'new-hash'},secret)).toBe(false);
    expect(employeeCredentialCurrent({...v,accountId:2},secret)).toBe(false);
    expect(employeeCredentialCurrent({...v,binding:'wrong'},secret)).toBe(false);
    expect(employeeCredentialCurrent(v,'other-secret')).toBe(false);
  });
  it('accepts legacy sessions only if account update predates the issue second',()=>{
    const v={accountId:1,expires,passwordHash:'fixture-hash',updatedAt:new Date(1799999999999)};
    expect(employeeCredentialCurrent(v,secret)).toBe(true);
    expect(employeeCredentialCurrent({...v,updatedAt:new Date(1800000000000)},secret)).toBe(false);
    expect(employeeCredentialCurrent({...v,updatedAt:new Date(1800000001000)},secret)).toBe(false);
    expect(employeeCredentialCurrent({...v,updatedAt:null},secret)).toBe(false);
    expect(employeeCredentialCurrent({...v,updatedAt:null,createdAt:new Date(1799999999999)},secret)).toBe(true);
    expect(employeeCredentialCurrent({...v,updatedAt:null,createdAt:new Date(1800000000000)},secret)).toBe(false);
    expect(employeeCredentialCurrent({...v,updatedAt:'invalid',createdAt:new Date(1799999999999)},secret)).toBe(false);
    expect(employeeCredentialCurrent({...v,updatedAt:new Date(1800000001000),createdAt:new Date(1799999999999)},secret)).toBe(false);
  });
  it('stores only a real password hash and returns the issued credential once with no-store',async()=>{
    const response=await resetOne(request(valid));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const result=await response.json();
    expect(result).toMatchObject({ok:true,empId:42});
    expect(result.temporaryPassword).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(f.params.tenantId).toBe(tenant);
    expect(f.params.empId).toBe(42);
    expect(f.params.hash).not.toBe(result.temporaryPassword);
    expect((await verifyPassword(result.temporaryPassword,String(f.params.hash))).ok).toBe(true);
    const query=String(f.query.mock.calls[0][0]);
    expect(query).toContain('AND a.TenantId = @tenantId');
    expect(query).toContain('MustChangePassword = 1');
    expect(query).toContain('UpdatedAt = SYSUTCDATETIME()');
    expect(query).not.toContain(result.temporaryPassword);
  });
  it('does not disclose a password when the tenant-scoped target is missing',async()=>{
    f.query.mockResolvedValue({rowsAffected:[0]});
    const response=await resetOne(request(valid));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({error:'ACCOUNT_NOT_FOUND_OR_DISABLED'});
  });
  it('refuses anonymous, non-admin, malformed and cross-site reset before database work',async()=>{
    f.auth.mockResolvedValue(NextResponse.json({error:'SESSION_REQUIRED'},{status:401}));
    expect((await resetOne(request(valid))).status).toBe(401);
    f.auth.mockResolvedValue({ok:true,userLevel:'user',isSuperAdmin:false,tenantId:tenant});
    expect((await resetOne(request(valid))).status).toBe(403);
    f.auth.mockResolvedValue({ok:true,userLevel:'admin',isSuperAdmin:false,tenantId:tenant});
    expect((await resetOne(request({...valid,empId:-1}))).status).toBe(400);
    expect((await resetOne(request(valid,{'sec-fetch-site':'cross-site'}))).status).toBe(403);
    expect(f.pool).not.toHaveBeenCalled();
  });
  it('retires the shared-password mass reset without touching existing accounts',async()=>{
    const response=await resetAll();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error:'BULK_RESET_RETIRED'});
    expect(f.pool).not.toHaveBeenCalled();
  });
  it('invalidates a credential binding after a real password hash change',async()=>{
    const before=await hashPassword('fixture-password-before');
    const after=await hashPassword('fixture-password-after');
    const oldBinding=employeeCredentialBinding(secret,42,before);
    expect(employeeCredentialCurrent({accountId:42,expires,binding:oldBinding,passwordHash:after,updatedAt:null},secret)).toBe(false);
  });
});
