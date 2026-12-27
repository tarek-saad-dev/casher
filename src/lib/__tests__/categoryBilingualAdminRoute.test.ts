import {beforeEach, describe, expect, it, vi} from 'vitest';
import {NextRequest, NextResponse} from 'next/server';

const state=vi.hoisted(()=>({names:true,manager:true,queries:[] as string[],bindings:[] as Array<[string,unknown]>}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/api-auth',()=>({
  authenticate:async()=>({tenantId:'00000000-0000-0000-0000-000000000001'}),
  requirePageAccess:async()=>state.manager?{tenantId:'00000000-0000-0000-0000-000000000001'}:NextResponse.json({error:'غير مصرح'},{status:403}),
  isAuthResult:(v:unknown)=>!!v && typeof v==='object' && 'tenantId' in v,
}));
vi.mock('@/lib/migrations/ensureCategorySortOrder',()=>({ensureTblCatSortOrderColumn:async()=>true,tblCatSortOrderSelect:()=> 'c.SortOrder'}));
vi.mock('@/lib/migrations/ensureServiceImageUrl',()=>({ensureTblProImageUrlColumn:async()=>false,tblProImageUrlSelect:()=> 'CAST(NULL AS NVARCHAR(200)) AS ImageUrl'}));
vi.mock('@/lib/booking/publicBookingServices',()=>({invalidatePublicBookingServicesCache:vi.fn()}));
vi.mock('@/lib/db',()=>{
  const make=()=>({
    input(key:string,...args:unknown[]){state.bindings.push([key,args.at(-1)]);return this;},
    async query(q:string){state.queries.push(q);
      if(q.includes("COL_LENGTH(N'dbo.TblCat'") && q.includes('AS names'))return {recordset:[{names:Number(state.names),sortOrder:1}]};
      if(q.includes('UPDATE [dbo].[TblCat]'))return {recordset:[{CatID:31,CatName:'Hair Protein',CatNameAr:'بروتين الشعر',CatNameEn:'Hair Protein',SortOrder:60}]};
      if(q.includes('COUNT(*) AS ServiceCount')&&!q.includes('LEFT JOIN'))return {recordset:[{ServiceCount:9}]};
      return {recordset:[{CatID:31,CatName:'Hair Protein',CatNameAr:'بروتين الشعر',CatNameEn:'Hair Protein',SortOrder:60,ServiceCount:9,ProID:12,ProName:'Argan',SPrice1:700,SalesCount:1,DurationMinutes:60}]};
    },
  });
  return {getPool:async()=>({request:make}),sql:{UniqueIdentifier:'UniqueIdentifier',Int:'Int',NVarChar:(n:number)=>'nvarchar'+n}};
});
import {GET as listCategories} from '@/app/api/services/categories/route';
import {PUT} from '@/app/api/services/categories/[id]/route';
import {GET as listServices} from '@/app/api/services/route';
import {invalidatePublicBookingServicesCache} from '@/lib/booking/publicBookingServices';

const put=(body:unknown)=>PUT(new NextRequest('http://localhost/api/services/categories/31',{method:'PUT',body:JSON.stringify(body)}),{params:Promise.resolve({id:'31'})});
beforeEach(()=>{state.names=true;state.manager=true;state.queries=[];state.bindings=[];vi.clearAllMocks()});
describe('category display names and admin order',()=>{
  it('returns both saved labels without replacing the canonical name',async()=>{
    const response=await listCategories();expect(response.status).toBe(200);
    expect((await response.json())[0]).toMatchObject({CatID:31,CatName:'Hair Protein',CatNameAr:'بروتين الشعر',CatNameEn:'Hair Protein'});
  });
  it('persists paired labels and invalidates the public cache on success',async()=>{
    const response=await put({CatNameAr:'بروتين الشعر',CatNameEn:'Hair Protein'});expect(response.status).toBe(200);
    expect((await response.json()).CatName).toBe('Hair Protein');
    expect(state.queries.find(q=>q.includes('UPDATE [dbo].[TblCat]'))).toContain('CatNameAr = @CatNameAr');
    expect(state.bindings).toContainEqual(['CatNameEn','Hair Protein']);
    expect(invalidatePublicBookingServicesCache).toHaveBeenCalled();
  });
  it('does not let a non-manager mutate the new fields',async()=>{
    state.manager=false;expect((await put({CatNameAr:'بروتين الشعر',CatNameEn:'Hair Protein'})).status).toBe(403);
    expect(state.queries.some(q=>q.includes('UPDATE [dbo].[TblCat]'))).toBe(false);
  });
  it('fails closed before migration, without request-time DDL',async()=>{
    state.names=false;expect((await put({CatNameAr:'بروتين الشعر',CatNameEn:'Hair Protein'})).status).toBe(503);
    expect(state.queries.some(q=>/ALTER TABLE|UPDATE \[dbo\]\.\[TblCat\]/i.test(q))).toBe(false);
  });
  it('uses the existing admin category order in POS list and retains canonical name',async()=>{
    const response=await listServices(new NextRequest('http://localhost/api/services'));expect(response.status).toBe(200);
    expect(state.queries.find(q=>q.includes('FROM [dbo].[TblPro] p'))).toMatch(/ORDER BY[\s\S]*c\.SortOrder[\s\S]*p\.CatID/);
    expect((await response.json())[0]).toMatchObject({CatName:'Hair Protein',CatNameAr:'بروتين الشعر',CatNameEn:'Hair Protein'});
  });
});
