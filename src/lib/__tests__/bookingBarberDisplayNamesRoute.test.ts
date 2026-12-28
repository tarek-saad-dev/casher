import {beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest,NextResponse} from 'next/server';
const state=vi.hoisted(()=>({tenantId:'11111111-1111-4111-8111-111111111111',allowed:true,role:'manager',ready:true,row:null as Record<string,unknown>|null,queries:[] as string[],params:[] as Array<[string,unknown]>,commits:0,rollbacks:0}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/api-auth',()=>({requirePageAccess:async()=>state.allowed?{tenantId:state.tenantId,isSuperAdmin:false,userLevel:'user',roles:[state.role]}:NextResponse.json({error:'denied'},{status:403}),isAuthResult:(v:unknown)=>!!v&&typeof v==='object'&&'tenantId' in v}));
vi.mock('@/lib/booking/publicBookingBarbers',()=>({invalidatePublicBookingBarbersCache:vi.fn()}));
vi.mock('@/lib/db',()=>{
 const request=()=>({input(name:string,...args:unknown[]){state.params.push([name,args.at(-1)]);return this;},async query(q:string){state.queries.push(q);if(q.includes('sys.columns'))return {recordset:state.ready?[{name:'EmpNameEn'},{name:'BookingDisplayNameAr'}]:[{name:'EmpNameEn'}]};
 if(q.includes('UPDATE dbo.TblEmp'))return {rowsAffected:[1]};return {recordset:state.row?[state.row]:[]};}});
 class Tx{async begin(){} async commit(){state.commits++;}async rollback(){state.rollbacks++;}}
 return{getPool:async()=>({request}),sql:{Int:'Int',UniqueIdentifier:'Uuid',NVarChar:(n:number)=>n,Transaction:Tx,Request:function(){return request();}}};
});
import {GET,PUT} from '@/app/api/admin/employees/[id]/booking-display-names/route';
import {invalidatePublicBookingBarbersCache} from '@/lib/booking/publicBookingBarbers';
import {normalizeBookingDisplayName,resolveBookingDisplayNameAr,bookingDisplayNameArSelect} from '@/lib/hr/bookingDisplayNames';
const ctx=(id='17')=>({params:Promise.resolve({id})});
const req=(body:unknown)=>new NextRequest('http://localhost/api/admin/employees/17/booking-display-names',{method:'PUT',body:JSON.stringify(body)});
const put=(body:unknown,id='17')=>PUT(req(body),ctx(id));
const get=()=>GET(new NextRequest('http://localhost/api/admin/employees/17/booking-display-names'),ctx());
const input={nameAr:'اسم عرض',nameEn:'M.shaban',expectedNameAr:null,expectedNameEn:'M.shaban'};
beforeEach(()=>{Object.assign(state,{allowed:true,role:'manager',ready:true,row:{EmpName:'اسم الموظف',BookingDisplayNameAr:null,EmpNameEn:'M.shaban'},queries:[],params:[],commits:0,rollbacks:0});vi.clearAllMocks();});
describe('booking display names route',()=>{
 it('returns canonical fallback separately from editable labels',async()=>{const res=await get();expect(res.status).toBe(200);expect(await res.json()).toEqual({available:true,canonicalName:'اسم الموظف',nameAr:null,nameEn:'M.shaban'});expect(state.params).toContainEqual(['tenantId',state.tenantId]);});
 it('updates only two tenant-scoped labels and invalidates after commit',async()=>{let res=await put(input);expect(res.status).toBe(200);expect(await res.json()).toEqual({ok:true,nameAr:'اسم عرض',nameEn:'M.shaban'});
  expect(state.queries.find(q=>q.includes('UPDATE dbo.TblEmp'))).toBe('UPDATE dbo.TblEmp SET BookingDisplayNameAr=@nameAr,EmpNameEn=@nameEn WHERE EmpID=@employeeId AND TenantId=@tenantId');
  expect(state.queries.some(q=>q.includes('UPDLOCK,HOLDLOCK'))).toBe(true);expect(state.params).toContainEqual(['tenantId',state.tenantId]);expect(state.params).toContainEqual(['nameEn','M.shaban']);expect(state.commits).toBe(1);expect(invalidatePublicBookingBarbersCache).toHaveBeenCalledTimes(1);
 });
 it('rejects stale and missing scoped employees, no write',async()=>{expect((await put({...input,expectedNameEn:'old'})).status).toBe(409);state.row=null;expect((await put(input)).status).toBe(404);expect(state.queries.some(q=>q.includes('UPDATE'))).toBe(false);expect(state.commits).toBe(0);});
 it('blocks unauthorized and non-manager roles without inspecting schema',async()=>{state.allowed=false;expect((await put(input)).status).toBe(403);state.allowed=true;state.role='cashier';expect((await get()).status).toBe(403);expect(state.queries).toHaveLength(0);});
 it('fails closed until schema ready; no DDL',async()=>{state.ready=false;expect(await (await get()).json()).toEqual({available:false});expect((await put(input)).status).toBe(503);expect(state.queries.some(q=>/ALTER|CREATE|UPDATE/i.test(q))).toBe(false);});
 it('rejects invalid values, unknown fields and IDs before SQL',async()=>{expect((await put({...input,nameEn:'x'.repeat(201)})).status).toBe(400);expect((await put({...input,EmpName:'changed'})).status).toBe(400);expect((await put(input,'17a')).status).toBe(400);expect(state.queries).toHaveLength(0);});
 it('uses only stored alias and canonical fallback, not an invented transliteration',()=>{expect(resolveBookingDisplayNameAr('عرض','أصل')).toBe('عرض');expect(resolveBookingDisplayNameAr(null,'أصل')).toBe('أصل');expect(normalizeBookingDisplayName(' M.shaban ')).toBe('M.shaban');expect(bookingDisplayNameArSelect(false,'e')).toBe('CAST(NULL AS NVARCHAR(200)) AS BookingDisplayNameAr');});
});
