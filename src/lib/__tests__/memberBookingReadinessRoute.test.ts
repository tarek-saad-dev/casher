import {beforeEach,describe,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
const fake=vi.hoisted(()=>({target:vi.fn(),info:vi.fn(),pool:vi.fn(),query:vi.fn(),schema:vi.fn(),subscription:vi.fn(),plan:vi.fn(),apps:vi.fn(),evaluation:vi.fn()}));
vi.mock('@/lib/db',()=>({getCurrentDbTarget:fake.target,getDbConnectionInfo:fake.info,getPool:fake.pool,sql:{NVarChar:(n:number)=>n,UniqueIdentifier:'uuid'}}));
vi.mock('@/lib/cut-club/memberOtp',()=>({secureBffKey:(header:string|null)=>header==='Bearer fixture',cutClubTenant:()=> 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'}));
vi.mock('@/lib/booking/memberBookingCancellationGuard',()=>({memberCancellationCapabilityEnabled:()=>false,assertInstalledMemberCancellationSchema:fake.schema}));
vi.mock('@/platform/commercial/planRepository',()=>({getTenantSubscription:fake.subscription,getPlan:fake.plan}));
vi.mock('@/platform/commercial/subscriptionLifecycle',()=>({evaluateSubscription:fake.evaluation}));
vi.mock('@/platform/apps/tenantApps',()=>({listTenantApps:fake.apps,installedAppCodes:()=>['booking']}));
import {GET} from '@/app/api/internal/member-booking/readiness/route';
import {classifyProxyAuth} from '@/lib/proxyPublicRoutes';
const req=(auth='Bearer fixture',query='')=>new NextRequest('https://fixture.example/api/internal/member-booking/readiness'+query,{headers:{authorization:auth}});
describe('internal member booking readiness boundary',()=>{
 beforeEach(()=>{
   fake.target.mockReset().mockReturnValue('local');fake.info.mockReset().mockReturnValue({target:'local',local:{database:'synthetic-db'}});
   fake.query.mockReset();fake.pool.mockReset().mockResolvedValue({request:()=>{const req={input:()=>req,query:fake.query};return req;}});
   fake.schema.mockReset().mockResolvedValue(undefined);fake.subscription.mockReset().mockResolvedValue({planCode:'fixture'});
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
});