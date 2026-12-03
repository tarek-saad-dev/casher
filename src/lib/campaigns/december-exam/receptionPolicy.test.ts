import {describe,it,expect} from 'vitest';
import {decemberReceptionRoleAllowed as allowed} from './receptionPolicy';
const tenant='413D433E-F36B-1410-8820-009EC495C7E1';
const staff=(roles:string[],tenantId=tenant,userId=20)=>({roles,tenantId,userId});
describe('December reception role policy',()=>{
 for(const role of ['admin','super_admin','manager','cashier','receptionist'])
  it('allows '+role,()=>expect(allowed(staff([role]),tenant,'true')).toBe(true));
 for(const roles of [[],['partner'],['barber'],['accountant'],['partner','cashier'],['partner','receptionist']])
  it('denies '+JSON.stringify(roles),()=>expect(allowed(staff(roles),tenant,'true')).toBe(false));
 it('denies another tenant even for super admin',()=>expect(allowed(staff(['super_admin'],'other'),tenant,'true')).toBe(false));
 it('denies missing tenant, disabled flag, and machine callers',()=>{
  expect(allowed(staff(['admin']),undefined,'true')).toBe(false);
  expect(allowed(staff(['cashier']),tenant,'false')).toBe(false);
  expect(allowed(staff(['admin'],tenant,0),tenant,'true')).toBe(false);
 });
 it('accepts the same tenant case-insensitively',()=>expect(allowed(staff(['receptionist'],tenant.toLowerCase()),tenant,'true')).toBe(true));
});
