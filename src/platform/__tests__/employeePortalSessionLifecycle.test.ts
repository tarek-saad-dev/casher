import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { hashPassword } from '@/lib/auth/passwordHash';

const f=vi.hoisted(()=>({
  cookie:undefined as string|undefined,
  row:null as null|{ID:number;EmpID:number;TenantId:string;PasswordHash:string;LockedUntil:Date|null;MustChangePassword:boolean;LoginName:string;UpdatedAt:Date|null;CreatedAt:Date;IsEnabled:boolean},
  race:false,
  resetAfterIdentityRead:undefined as string|undefined,
}));
vi.mock('server-only',()=>({}));
vi.mock('next/headers',()=>({cookies:async()=>({
  get:()=>f.cookie?{value:f.cookie}:undefined,
  set:(_name:string,value:string)=>{f.cookie=value;},
  delete:()=>{f.cookie=undefined;},
})}));
vi.mock('@/lib/db',()=>({getPool:async()=>({request:()=>{
  const p:Record<string,unknown>={};
  const req={input:(name:string,value:unknown)=>{p[name]=value;return req;},
    query:async(sql:string)=>{
      const row=f.row;
      const scope=!!row&&row.ID===p.accountId&&row.TenantId===p.tenantId&&row.IsEnabled;
      if(sql.includes('SELECT a.ID, a.EmpID'))return {recordset:row?.IsEnabled&&row.LoginName===p.login?[{...row}]:[]};
      if(sql.includes('SELECT a.ID, a.MustChangePassword')){
        const recordset=scope&&row!.EmpID===p.empId?[{...row}]:[];
        if(recordset.length&&f.resetAfterIdentityRead){
          row!.PasswordHash=f.resetAfterIdentityRead;
          row!.MustChangePassword=true;
          row!.UpdatedAt=new Date();
          f.resetAfterIdentityRead=undefined;
        }
        return {recordset};
      }
      if(sql.includes('SELECT PasswordHash FROM'))return {recordset:scope&&row!.EmpID===p.empId?[{PasswordHash:row!.PasswordHash}]:[]};
      if(sql.includes('SET FailedAttempts=0,LockedUntil=NULL')){
        if(f.race){f.race=false;row!.PasswordHash='changed-during-login';}
        return {rowsAffected:[scope&&row!.PasswordHash===p.hash?1:0]};
      }
      if(sql.includes('SET PasswordHash=@newHash')){
        if(!scope||row!.EmpID!==p.empId||row!.PasswordHash!==p.oldHash)return {rowsAffected:[0]};
        row!.PasswordHash=String(p.newHash);row!.MustChangePassword=false;row!.UpdatedAt=new Date();
        return {rowsAffected:[1]};
      }
      if(sql.includes('SET FailedAttempts = CASE'))return {rowsAffected:[scope&&row!.PasswordHash===p.hash?1:0]};
      throw Error('Unexpected fixture SQL');
    }};
  return req;
}})}));
import { loginEmployee, getEmployeePortalIdentity, changeEmployeePassword } from '@/lib/employee-portal/auth';
import { EMPLOYEE_SESSION_TTL_SECONDS } from '@/lib/employee-portal/credentialBinding';
const secret='fixture-only-employee-session-secret';
const tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const initial='fixture-initial-password';
const next='fixture-replacement-password';
beforeEach(async()=>{
  vi.stubEnv('EMPLOYEE_PORTAL_SECRET',secret);
  f.cookie=undefined;f.race=false;f.resetAfterIdentityRead=undefined;
  f.row={ID:2,EmpID:42,TenantId:tenant,PasswordHash:await hashPassword(initial),LockedUntil:null,MustChangePassword:true,LoginName:'fixture-employee',UpdatedAt:null,CreatedAt:new Date(Date.now()-60000),IsEnabled:true};
});
afterEach(()=>vi.unstubAllEnvs());
describe('actual employee session functions over isolated cookie and SQL fixtures',()=>{
  it('logs in, forces password change, rejects replay of old cookie and accepts the new credential',async()=>{
    expect(await loginEmployee('fixture-employee',initial)).toBe(true);
    const old=f.cookie!;
    expect(await getEmployeePortalIdentity()).toMatchObject({empId:42,tenantId:tenant,mustChangePassword:true});
    expect(await getEmployeePortalIdentity()).not.toHaveProperty('binding');
    expect(await getEmployeePortalIdentity()).not.toHaveProperty('PasswordHash');
    expect(await changeEmployeePassword(initial,next)).toBe(true);
    expect(f.cookie).toBeUndefined();
    f.cookie=old;
    expect(await getEmployeePortalIdentity()).toBeNull();
    expect(await loginEmployee('fixture-employee',initial)).toBe(false);
    expect(await loginEmployee('fixture-employee',next)).toBe(true);
    expect(await getEmployeePortalIdentity()).toMatchObject({mustChangePassword:false});
  });
  it('rejects the old session immediately after an administrator replaces the hash',async()=>{
    expect(await loginEmployee('fixture-employee',initial)).toBe(true);
    f.row!.PasswordHash=await hashPassword(next);
    f.row!.MustChangePassword=true;
    f.row!.UpdatedAt=new Date();
    expect(await getEmployeePortalIdentity()).toBeNull();
    expect(await loginEmployee('fixture-employee',next)).toBe(true);
    expect(await getEmployeePortalIdentity()).toMatchObject({mustChangePassword:true});
  });
  it('does not issue a cookie when reset races with a successful password verification',async()=>{
    f.race=true;
    expect(await loginEmployee('fixture-employee',initial)).toBe(false);
    expect(f.cookie).toBeUndefined();
  });
  it.each([initial,next])('rejects password change if admin reset races after session admission (credential %s)',async(currentPassword)=>{
    expect(await loginEmployee('fixture-employee',initial)).toBe(true);
    const resetHash=await hashPassword(next);
    f.resetAfterIdentityRead=resetHash;
    expect(await changeEmployeePassword(currentPassword,'fixture-third-password')).toBe(false);
    expect(f.row!.PasswordHash).toBe(resetHash);
    expect(f.row!.MustChangePassword).toBe(true);
    expect(await getEmployeePortalIdentity()).toBeNull();
  });
  it('retains an untouched legacy signed cookie with null UpdatedAt but rejects it following reset',async()=>{
    const payload={accountId:2,empId:42,tenantId:tenant,expires:Math.floor(Date.now()/1000)+EMPLOYEE_SESSION_TTL_SECONDS};
    const data=Buffer.from(JSON.stringify(payload)).toString('base64url');
    f.cookie=data+'.'+createHmac('sha256',secret).update('employee-portal-v1:'+data).digest('base64url');
    expect(await getEmployeePortalIdentity()).toMatchObject({empId:42});
    f.row!.UpdatedAt=new Date();
    f.row!.PasswordHash=await hashPassword(next);
    expect(await getEmployeePortalIdentity()).toBeNull();
  });
});
