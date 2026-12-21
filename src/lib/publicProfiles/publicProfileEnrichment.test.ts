import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
const m=vi.hoisted(()=>({pool:vi.fn(),branches:vi.fn(),barbers:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({getPool:m.pool,sql:{}}));
vi.mock('@/lib/businessDate',()=>({getCairoBusinessDate:()=> '2026-12-07'}));
vi.mock('@/lib/booking/publicBookingBarberPolicy',()=>({isBarberJob:(x:string)=>x==='Barber',isEmployeeActive:(x:boolean)=>x!==false}));
vi.mock('@/lib/hr/testEmployeePolicy',()=>({isEmployeeHiddenFromPublicBooking:(x:string)=>x?.startsWith('[TEST]')}));
vi.mock('./publicProfileReadRepository',()=>({loadPublishedBranchRows:m.branches,loadPublishedBarberRows:m.barbers}));
import { enrichPublicBranches,enrichPublicBarbers } from './publicProfileEnrichment';
const tenant='11111111-1111-4111-8111-111111111111';
const foreign='22222222-2222-4222-8222-222222222222';
const branch={branchId:1,branchCode:'GLEEM',address:'existing address'};
const barber={empId:11,branches:[{branchCode:'GLEEM'},{branchCode:'CAMP'}],serviceIds:[9,10],shortBio:null,bio:null};
const branchRow=(over:Record<string,unknown>={})=>({TenantId:tenant,BranchId:1,Published:true,Revision:2,ProfileJson:JSON.stringify({addressEn:'Alexandria'}),...over});
const barberRow=(over:Record<string,unknown>={})=>({TenantId:tenant,BranchId:1,EmpId:11,BranchCode:'GLEEM',EmpName:'Barber A',Job:'Barber',isActive:true,Published:true,Revision:2,ProfileJson:JSON.stringify({shortBioAr:'قص الشعر',specialtyServiceIds:[9,99]}),...over});
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv('PUBLIC_PROFILES_READ_ENABLED','true');m.pool.mockResolvedValue({});m.branches.mockResolvedValue([]);m.barbers.mockResolvedValue([]);});
afterEach(()=>vi.unstubAllEnvs());
describe('published public profile enrichment',()=>{
 it('does no database work with feature off or an empty or invalid scope',async()=>{
  vi.stubEnv('PUBLIC_PROFILES_READ_ENABLED','false');
  expect(await enrichPublicBranches(tenant,[branch])).toEqual([branch]);
  expect(await enrichPublicBarbers(tenant,[barber])).toEqual([barber]);
  vi.stubEnv('PUBLIC_PROFILES_READ_ENABLED','true');
  expect(await enrichPublicBranches('invalid',[branch])).toEqual([branch]);
  expect(await enrichPublicBarbers(tenant,[])).toEqual([]);
  expect(m.pool).not.toHaveBeenCalled();
 });
 it('only adds validated published data for the admitted tenant and branch, without mutation',async()=>{
  m.branches.mockResolvedValue([branchRow({TenantId:foreign}),branchRow({BranchId:2}),branchRow({Published:false}),branchRow()]);
  const result=await enrichPublicBranches(tenant,[branch]);
  expect(result[0]).toMatchObject({...branch,publicProfile:{addressEn:'Alexandria'}});
  expect(result[0]?.publicProfile).not.toHaveProperty('tenantId');
  expect(branch).not.toHaveProperty('publicProfile');
  expect(m.branches).toHaveBeenCalledTimes(1);
 });
 it('omits malformed or revoked data on the next request and tolerates storage failure',async()=>{
  m.branches.mockResolvedValueOnce([branchRow()]).mockResolvedValueOnce([branchRow({Published:false})]).mockResolvedValueOnce([branchRow({ProfileJson:'bad'})]).mockRejectedValueOnce(new Error('unavailable'));
  expect((await enrichPublicBranches(tenant,[branch]))[0]).toHaveProperty('publicProfile');
  for(let i=0;i<3;i++)expect(await enrichPublicBranches(tenant,[branch])).toEqual([branch]);
 });
 it('keeps profiles branch-scoped, filters stale specialty IDs and does not change booking eligibility',async()=>{
  m.barbers.mockResolvedValue([barberRow(),barberRow({BranchId:2,BranchCode:'CAMP',ProfileJson:JSON.stringify({shortBioAr:'نبذة ثانية',specialtyServiceIds:[10]})}),barberRow({BranchCode:'OTHER'}),barberRow({TenantId:foreign}),barberRow({EmpId:12})]);
  const result=await enrichPublicBarbers(tenant,[barber]);
  expect(result[0]?.publicProfiles?.map(p=>p.branchCode)).toEqual(['CAMP','GLEEM']);
  expect(result[0]?.publicProfiles?.find(p=>p.branchCode==='GLEEM')?.specialtyServiceIds).toEqual([9]);
  expect(result[0]?.shortBio).toBeNull();
  expect(result[0]?.serviceIds).toEqual([9,10]);
  expect(barber).not.toHaveProperty('publicProfiles');
  expect(m.barbers).toHaveBeenCalledTimes(1);
  const selected=await enrichPublicBarbers(tenant,[barber],'GLEEM');
  expect(selected[0]?.shortBio).toBe('قص الشعر');
  expect(selected[0]?.publicProfiles).toHaveLength(1);
 });
 it('ignores revoked, hidden, nonbarber and malformed staff profiles',async()=>{
  m.barbers.mockResolvedValue([barberRow({Published:false}),barberRow({EmpName:'[TEST] hidden'}),barberRow({Job:'Cashier'}),barberRow({isActive:false}),barberRow({ProfileJson:'null'})]);
  expect(await enrichPublicBarbers(tenant,[barber])).toEqual([barber]);
  expect(await enrichPublicBarbers(tenant,[barber],'OTHER')).toEqual([barber]);
 });
});
