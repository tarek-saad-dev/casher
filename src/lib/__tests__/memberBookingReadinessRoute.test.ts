import {beforeEach,describe,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
const fake=vi.hoisted(()=>({target:vi.fn(),info:vi.fn(),pool:vi.fn(),query:vi.fn(),schema:vi.fn(),moveSchema:vi.fn(),moveFacts:vi.fn(),subscription:vi.fn(),plan:vi.fn(),apps:vi.fn(),evaluation:vi.fn()}));
vi.mock('@/lib/db',()=>({getCurrentDbTarget:fake.target,getDbConnectionInfo:fake.info,getPool:fake.pool,sql:{NVarChar:(n:number)=>n,UniqueIdentifier:'uuid'}}));
vi.mock('@/lib/cut-club/memberOtp',()=>({secureBffKey:(header:string|null)=>header==='Bearer fixture',cutClubTenant:()=> 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'}));
vi.mock('@/lib/booking/memberBookingCancellationGuard',()=>({memberCancellationCapabilityEnabled:()=>false,assertInstalledMemberCancellationSchema:fake.schema}));
vi.mock('@/lib/booking/memberRescheduleInstalledSchema',async(importOriginal)=>({...await importOriginal<typeof import('@/lib/booking/memberRescheduleInstalledSchema')>(),assertMemberMoveInstalledSchema:fake.moveSchema,readMemberMoveSchemaFacts:fake.moveFacts}));
vi.mock('@/platform/commercial/planRepository',()=>({getTenantSubscription:fake.subscription,getPlan:fake.plan}));
vi.mock('@/platform/commercial/subscriptionLifecycle',()=>({evaluateSubscription:fake.evaluation}));
vi.mock('@/platform/apps/tenantApps',()=>({listTenantApps:fake.apps,installedAppCodes:()=>['booking']}));
import {GET} from '@/app/api/internal/member-booking/readiness/route';
import {GET as rescheduleGET} from '@/app/api/internal/member-booking/reschedule-readiness/route';
import {GET as factsGET} from '@/app/api/internal/member-booking/reschedule-schema-facts/route';
import {MEMBER_MOVE_FACT_KEYS} from '@/lib/booking/memberRescheduleInstalledSchema';
import {classifyProxyAuth} from '@/lib/proxyPublicRoutes';
const resReq=(auth='Bearer fixture',query='')=>new NextRequest('https://fixture.example/api/internal/member-booking/reschedule-readiness'+query,{headers:{authorization:auth}});
const req=(auth='Bearer fixture',query='')=>new NextRequest('https://fixture.example/api/internal/member-booking/readiness'+query,{headers:{authorization:auth}});
describe('internal member booking readiness boundary',()=>{
 beforeEach(()=>{
   fake.target.mockReset().mockReturnValue('local');fake.info.mockReset().mockReturnValue({target:'local',local:{database:'synthetic-db'}});
   fake.query.mockReset();fake.pool.mockReset().mockResolvedValue({request:()=>{const req={input:()=>req,query:fake.query};return req;}});
   fake.schema.mockReset().mockResolvedValue(undefined);fake.moveSchema.mockReset().mockResolvedValue(undefined);fake.moveFacts.mockReset().mockResolvedValue(Object.fromEntries(MEMBER_MOVE_FACT_KEYS.map(k=>[k,true])));fake.subscription.mockReset().mockResolvedValue({planCode:'fixture'});
   fake.plan.mockReset().mockResolvedValue({});fake.apps.mockReset().mockResolvedValue([]);fake.evaluation.mockReset().mockReturnValue({allowed:true});
   process.env.LOCAL_DB_NAME='synthetic-db';process.env.LOCAL_DB_USER='fixture-user';process.env.CUT_CLUB_AUTH_TENANT_CODE='CUT_FIXTURE';
 });
 it('only the exact internal readiness path has a bearer-shape proxy pre-gate, not anonymous or sibling routes',()=>{
   expect(classifyProxyAuth('/api/internal/member-booking/readiness').kind).toBe('service_token');
   expect(classifyProxyAuth('/api/internal/member-booking/readiness/anything').kind).not.toBe('service_token');
   expect(classifyProxyAuth('/api/internal/member-booking/readinessx').kind).not.toBe('service_token');
 });
 it('denies unauthorized and selector requests before any pool access',async()=>{
   expect((await GET(req('Bearer wrong'))).status).toBe(401);
   expect((await GET(req(undefined,'?tenantId=other'))).status).toBe(400);
   expect(fake.pool).not.toHaveBeenCalled();
 });
 it('never opens cloud pool and exposes only boolean readiness',async()=>{
   fake.target.mockReturnValue('cloud');
   const r=await GET(req());expect(r.status).toBe(200);const b=await r.json();expect(b).toMatchObject({ok:true,version:1,localTarget:false,cancellationActivationReady:false,rescheduleActivationReady:false});
   expect(fake.pool).not.toHaveBeenCalled();expect(Object.entries(b).every(([k,v])=>k==='version'?v===1:typeof v==='boolean')).toBe(true);
 });
 it('validates actual expected pool identity before tenant, schema or entitlement',async()=>{
   fake.query.mockResolvedValue({recordset:[{LocalSqlServer:1,DatabaseIdentityMatches:0,PrincipalIdentityMatches:1,MetadataVisible:1}]});
   const b=await(await GET(req())).json();expect(b).toMatchObject({localTarget:true,databaseIdentityMatches:false,cancellationActivationReady:false,cancellationSchemaReady:false});
   expect(fake.schema).not.toHaveBeenCalled();expect(fake.apps).not.toHaveBeenCalled();
 });
 it('uses same validated pool and reports readiness with feature still off; never exposes raw values',async()=>{
   fake.query.mockResolvedValueOnce({recordset:[{LocalSqlServer:1,DatabaseIdentityMatches:1,PrincipalIdentityMatches:1,MetadataVisible:1}]}).mockResolvedValueOnce({recordset:[{MemberSessionSchemaReady:1}]}).mockResolvedValueOnce({recordset:[{CutTenantMapped:1,CutGleemMapped:1,CutCampMapped:1,CutCanonicalMappingsUnique:1,CutNoUnexpectedActiveMappings:1}]});
   const r=await GET(req());expect(r.status).toBe(200);expect(r.headers.get('Cache-Control')).toContain('no-store');const b=await r.json();
   expect(b).toMatchObject({localTarget:true,localSqlServer:true,databaseIdentityMatches:true,principalIdentityMatches:true,metadataVisible:true,cutAuthConfigured:true,memberSessionSchemaReady:true,cutTenantMapped:true,cutCanonicalBranches:true,cutGleemMapped:true,cutCampMapped:true,cutCanonicalPairVerified:true,bookingEntitled:true,cancellationEnabled:false,cancellationSchemaReady:true,cancellationActivationReady:true,cancellationActiveReady:false,rescheduleSchemaReady:false,rescheduleActivationReady:false,rescheduleActiveReady:false});
   expect(fake.pool).toHaveBeenCalledTimes(1);expect(fake.schema).toHaveBeenCalledWith(await fake.pool.mock.results[0].value);
   expect(JSON.stringify(b)).not.toContain('fixture-user');expect(JSON.stringify(b)).not.toContain('synthetic-db');expect(Object.entries(b).every(([k,v])=>k==='version'?v===1:typeof v==='boolean')).toBe(true);
 });

 it('protects exactly the reschedule metadata route and denies unauthorized or parameterized requests',async()=>{
   expect(classifyProxyAuth('/api/internal/member-booking/reschedule-readiness').kind).toBe('service_token');
   expect(classifyProxyAuth('/api/internal/member-booking/reschedule-readiness/child').kind).not.toBe('service_token');
   expect((await rescheduleGET(resReq('Bearer wrong'))).status).toBe(401);
   expect((await rescheduleGET(resReq(undefined,'?branch=other'))).status).toBe(400);
   expect(fake.pool).not.toHaveBeenCalled();
 });
 const proof=()=>fake.query.mockResolvedValueOnce({recordset:[{LocalSqlServer:1,DatabaseIdentityMatches:1,PrincipalIdentityMatches:1,MetadataVisible:1}]}).mockResolvedValueOnce({recordset:[{MemberSessionSchemaReady:1}]}).mockResolvedValueOnce({recordset:[{CutTenantMapped:1,CutGleemMapped:1,CutCampMapped:1,CutCanonicalMappingsUnique:1,CutNoUnexpectedActiveMappings:0}]});
 it('checks installed reschedule metadata against the same exact validated local pool and never activates',async()=>{
   proof();const response=await rescheduleGET(resReq());const b=await response.json();
   expect(b).toMatchObject({rescheduleSchemaReady:true,rescheduleActivationReady:false,rescheduleActiveReady:false,cutCanonicalPairVerified:true,cutCanonicalBranches:false});
   expect(fake.pool).toHaveBeenCalledTimes(1);expect(fake.moveSchema).toHaveBeenCalledWith(await fake.pool.mock.results[0].value);
   expect(response.headers.get('Cache-Control')).toContain('no-store');
   expect(Object.entries(b).every(([k,v])=>k==='version'?v===1:typeof v==='boolean')).toBe(true);
   proof();const old=await(await GET(req())).json();expect(old.rescheduleSchemaReady).toBe(false);expect(fake.moveSchema).toHaveBeenCalledTimes(1);
 });
 it('never invokes reschedule metadata under wrong pool, missing CUT pair or failed entitlement; metadata error stays closed',async()=>{
   fake.target.mockReturnValue('cloud');expect((await(await rescheduleGET(resReq())).json()).rescheduleSchemaReady).toBe(false);expect(fake.moveSchema).not.toHaveBeenCalled();
   fake.target.mockReturnValue('local');
   fake.query.mockResolvedValueOnce({recordset:[{LocalSqlServer:1,DatabaseIdentityMatches:1,PrincipalIdentityMatches:0,MetadataVisible:1}]});
   expect((await(await rescheduleGET(resReq())).json()).rescheduleSchemaReady).toBe(false);expect(fake.moveSchema).not.toHaveBeenCalled();
   fake.query.mockResolvedValueOnce({recordset:[{LocalSqlServer:1,DatabaseIdentityMatches:1,PrincipalIdentityMatches:1,MetadataVisible:1}]}).mockResolvedValueOnce({recordset:[{MemberSessionSchemaReady:1}]}).mockResolvedValueOnce({recordset:[{CutTenantMapped:1,CutGleemMapped:0,CutCampMapped:1,CutCanonicalMappingsUnique:1,CutNoUnexpectedActiveMappings:0}]});
   expect((await(await rescheduleGET(resReq())).json()).rescheduleSchemaReady).toBe(false);expect(fake.moveSchema).not.toHaveBeenCalled();
   proof();fake.evaluation.mockReturnValueOnce({allowed:false});
   expect((await(await rescheduleGET(resReq())).json()).rescheduleSchemaReady).toBe(false);expect(fake.moveSchema).not.toHaveBeenCalled();
   proof();fake.moveSchema.mockRejectedValueOnce(Error('private synthetic schema detail'));
   const b=await(await rescheduleGET(resReq())).json();expect(b.rescheduleSchemaReady).toBe(false);expect(b.rescheduleActivationReady).toBe(false);expect(JSON.stringify(b)).not.toContain('private synthetic');
 });

 it('fixed guard facts require exact signed GET and same local pool, no extra selector or scope',async()=>{
   const call=(auth='Bearer fixture',query='')=>factsGET(new NextRequest('https://fixture.example/api/internal/member-booking/reschedule-schema-facts'+query,{headers:{authorization:auth}}));
   expect(classifyProxyAuth('/api/internal/member-booking/reschedule-schema-facts').kind).toBe('service_token');
   expect(classifyProxyAuth('/api/internal/member-booking/reschedule-schema-facts/child').kind).not.toBe('service_token');
   expect((await call('Bearer wrong')).status).toBe(401);expect((await call(undefined,'?table=arbitrary')).status).toBe(400);
   expect(fake.pool).not.toHaveBeenCalled();
   proof();fake.moveSchema.mockRejectedValueOnce(Error('private fixture'));
   fake.moveFacts.mockResolvedValueOnce(Object.fromEntries(MEMBER_MOVE_FACT_KEYS.map(k=>[k,k!=='slotClaimUniqueIndexReady'])));
   const b=await(await call()).json();expect(b).toMatchObject({metadataProbeComplete:true,rescheduleSchemaReady:false,rescheduleActivationReady:false,slotClaimUniqueIndexReady:false,bookingHeaderColumnsReady:true});
   expect(fake.moveFacts).toHaveBeenCalledWith(await fake.pool.mock.results[0].value);expect(fake.pool).toHaveBeenCalledTimes(1);
   expect(Object.entries(b).every(([k,v])=>k==='version'?v===1:typeof v==='boolean')).toBe(true);expect(JSON.stringify(b)).not.toContain('private fixture');
   proof();fake.moveSchema.mockRejectedValueOnce(Error('private mismatch'));
   const mismatch=await(await call()).json();expect(mismatch.metadataProbeComplete).toBe(false);expect(MEMBER_MOVE_FACT_KEYS.every(k=>mismatch[k]===false)).toBe(true);
 });
});
