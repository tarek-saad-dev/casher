import { NextRequest,NextResponse } from 'next/server';
import { afterEach,describe,expect,it,vi } from 'vitest';
const h=vi.hoisted(()=>({tenant:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',sessionTenant:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',branchCode:'CAMP_CAESAR',canOperate:true,isAdmin:true,preview:vi.fn(async()=>({fingerprint:'a'.repeat(64),canApply:true,state:{},reason:null})),replay:vi.fn(async()=>null),audit:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({
 requireAdmin:async()=>h.isAdmin?{ok:true,tenantId:h.tenant,activeBranchId:77,activeBranchCode:h.branchCode,userId:7,userName:'Fixture'}:NextResponse.json({error:'denied'},{status:403}),
 requireTenantSession:async()=>({UserID:7,TenantId:h.sessionTenant,ActiveBranchID:77}),
 isAuthResult:(v:unknown)=>!(v instanceof NextResponse),
}));
vi.mock('@/lib/branch/access',()=>({validateUserBranchAccess:async()=>({canOperate:h.canOperate})}));
vi.mock('@/lib/sales/historicalHighlightsTypeCorrection',()=>({
 HISTORICAL_HIGHLIGHTS_CORRECTION:{branchCode:'CAMP_CAESAR',invoiceId:12128,detailId:39331,authority:'CUT_BOOKING_SERVICE_1057_OWNER_CONFIRMED'},
 HistoricalTypeError:class extends Error{statusCode=409},
 historicalHighlightsEnabled:()=>process.env.CUT_HISTORICAL_12128_TYPE_CORRECTION_ENABLED==='true',
 historicalFingerprint:vi.fn(),lockHistoricalHighlights:vi.fn(),updateHistoricalHighlightsType:vi.fn(),
 previewHistoricalHighlights:h.preview,
}));
vi.mock('@/lib/sales/historicalHighlightsTypeEvent',()=>({historicalTypeReplay:h.replay,recordHistoricalTypeEvent:vi.fn()}));
vi.mock('@/lib/sensitiveActionAudit',()=>({executeAuditedAction:h.audit,isAuditedActionError:()=>false}));
import {GET,POST} from '@/app/api/admin/reports/historical-highlights-correction/route';
const post=(body:Record<string,unknown>)=>POST(new NextRequest('http://localhost/api/admin/reports/historical-highlights-correction',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
afterEach(()=>{h.sessionTenant=h.tenant;h.branchCode='CAMP_CAESAR';h.canOperate=true;h.isAdmin=true;h.preview.mockClear();h.replay.mockClear();h.audit.mockClear();vi.unstubAllEnvs();});
describe('historical correction HTTP scope and default-off gate',()=>{
 it('preview is read-only and requires signed admin and exact operative branch',async()=>{
   h.isAdmin=false;expect((await GET()).status).toBe(403);
   h.isAdmin=true;h.branchCode='GLEEM';expect((await GET()).status).toBe(404);
   h.branchCode='CAMP_CAESAR';h.canOperate=false;expect((await GET()).status).toBe(404);
   h.canOperate=true;h.sessionTenant='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';expect((await GET()).status).toBe(404);
   expect(h.preview).not.toHaveBeenCalled();
   h.sessionTenant=h.tenant;const result=await GET();expect(result.status).toBe(200);
   expect(await result.json()).toMatchObject({canApply:true,applyEnabled:false});
   expect(h.preview).toHaveBeenCalledWith(expect.objectContaining({tenantId:h.tenant,branchId:77,actorUserId:7}));
   expect(h.audit).not.toHaveBeenCalled();
 });
 it('POST disabled by default and refuses malformed explicit proof even when flag enabled',async()=>{
   vi.stubEnv('CUT_HISTORICAL_12128_TYPE_CORRECTION_ENABLED','false');expect((await post({})).status).toBe(409);
   vi.stubEnv('CUT_HISTORICAL_12128_TYPE_CORRECTION_ENABLED','true');expect((await post({})).status).toBe(400);
   expect((await post({requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',expectedFingerprint:'a'.repeat(64),confirmation:'wrong',reason:'fixture'})).status).toBe(400);
   expect(h.replay).not.toHaveBeenCalled();expect(h.audit).not.toHaveBeenCalled();
 });
});
