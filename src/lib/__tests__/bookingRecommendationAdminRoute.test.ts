import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const state=vi.hoisted(()=>({
  tenantId:'11111111-1111-4111-8111-111111111111', allowed:true, ready:true,
  row:null as Record<string,unknown>|null, queries:[] as string[], params:[] as Array<[string,unknown]>,
  committed:0, rolledBack:0,
}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/api-auth',()=>({
  requirePageAccess:async()=>state.allowed?{tenantId:state.tenantId}:NextResponse.json({error:'غير مصرح'},{status:403}),
  isAuthResult:(v:unknown)=>!!v&&typeof v==='object'&&'tenantId' in v,
}));
vi.mock('@/lib/booking/publicBookingServices',()=>({invalidatePublicBookingServicesCache:vi.fn()}));
vi.mock('@/lib/db',()=>{
  const request=()=>({
    input(name:string,...args:unknown[]){state.params.push([name,args.at(-1)]);return this;},
    async query(q:string){
      state.queries.push(q);
      if(q.includes('sys.columns'))return {recordset:[{Ready:Number(state.ready)}]};
      if(q.includes('UPDATE dbo.TblPro'))return {rowsAffected:[1],recordset:[{BookingRecommendationRank:[...state.params].reverse().find(([k])=>k==='rank')?.[1]}]};
      return {recordset:state.row?[state.row]:[]};
    }
  });
  class Tx {async begin(){} async commit(){state.committed++;} async rollback(){state.rolledBack++;}}
  return {getPool:async()=>({request}),sql:{UniqueIdentifier:'Uuid',Int:'Int',Transaction:Tx,Request:function(){return request();}}};
});
import { GET, PUT } from '@/app/api/services/[id]/booking-recommendation/route';
import { invalidatePublicBookingServicesCache } from '@/lib/booking/publicBookingServices';

const context=(id='17')=>({params:Promise.resolve({id})});
const put=(body:unknown,id='17')=>PUT(new NextRequest('http://localhost/api/services/'+id+'/booking-recommendation',{method:'PUT',body:JSON.stringify(body)}),context(id));
const get=()=>GET(new NextRequest('http://localhost/api/services/17/booking-recommendation'),context());
const wrote=()=>state.queries.some(q=>q.includes('UPDATE dbo.TblPro'));
beforeEach(()=>{
 state.allowed=true;state.ready=true;state.queries=[];state.params=[];state.committed=0;state.rolledBack=0;
 state.row={ProID:17,ProName:'Hair Cut',ProNameAr:'قص',SPrice1:200,DurationMinutes:30,ProType:'serv',CatType:'serv',CatName:'Hair Cut',CatID:1,isDeleted:0,BookingRecommendationRank:null};
 vi.clearAllMocks();
});
describe('booking recommendation settings',()=>{
 it('reads existing rank only for authorized scoped service',async()=>{
  const r=await get();expect(r.status).toBe(200);expect(await r.json()).toMatchObject({available:true,rank:null,eligible:true});
  expect(state.params).toContainEqual(['tenantId',state.tenantId]);
  expect(wrote()).toBe(false);
 });
 it('denies unauthorized without touching schema or data',async()=>{
  state.allowed=false;expect((await put({rank:1,expectedRank:null})).status).toBe(403);
  expect(state.queries).toHaveLength(0);
 });
 it('reports schema not ready and never mutates the database from request',async()=>{
  state.ready=false;expect(await (await get()).json()).toMatchObject({available:false});
  expect((await put({rank:1,expectedRank:null})).status).toBe(503);
  expect(state.queries.some(q=>/ALTER|CREATE TABLE|UPDATE dbo.TblPro/i.test(q))).toBe(false);
 });
 it('rejects invalid ids, string/fractional/zero rank, and missing compare value before writing',async()=>{
  for(const value of [{rank:'1',expectedRank:null},{rank:0,expectedRank:null},{rank:1.5,expectedRank:null},{rank:1}]){
   expect((await put(value)).status).toBe(400);
  }
  expect((await put({rank:1,expectedRank:null},'17x')).status).toBe(400);
  expect(wrote()).toBe(false);
 });
 it('rejects missing scoped service, ineligible catalog items and stale comparison',async()=>{
  const row=state.row!;state.row=null;expect((await put({rank:1,expectedRank:null})).status).toBe(404);
  state.row={...row,ProType:'pro'};expect((await put({rank:1,expectedRank:null})).status).toBe(409);
  state.row={...row,BookingRecommendationRank:2};expect((await put({rank:1,expectedRank:null})).status).toBe(409);
  expect(wrote()).toBe(false);expect(invalidatePublicBookingServicesCache).not.toHaveBeenCalled();
 });
 it('writes exactly the scoped positive rank and invalidates only after commit',async()=>{
  const r=await put({rank:1,expectedRank:null});expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({rank:1});
  expect(state.params).toContainEqual(['tenantId',state.tenantId]);expect(state.params).toContainEqual(['rank',1]);
  expect(state.queries.find(q=>q.includes('UPDATE dbo.TblPro'))).toMatch(/TenantId\s*=\s*@tenantId/i);
  expect(state.committed).toBe(1);expect(invalidatePublicBookingServicesCache).toHaveBeenCalledTimes(1);
 });
 it('can remove an existing rank without changing service facts',async()=>{
  state.row={...state.row,BookingRecommendationRank:2};const r=await put({rank:null,expectedRank:2});expect(r.status).toBe(200);expect(await r.json()).toMatchObject({rank:null});
  expect(state.params).toContainEqual(['rank',null]);expect(state.committed).toBe(1);
 });
});
