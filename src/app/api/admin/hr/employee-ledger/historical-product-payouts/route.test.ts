import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const m=vi.hoisted(()=>({access:vi.fn(),branch:vi.fn(),grants:vi.fn(),preview:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requirePageAccess:m.access,isAuthResult:(v:unknown)=>Boolean(v&&typeof v==='object'&&'tenantId' in v)}));
vi.mock('@/lib/branch/context',()=>({requireActiveBranchContext:m.branch,isActiveBranchContext:(v:unknown)=>Boolean(v&&typeof v==='object'&&'branchId' in v)}));
vi.mock('@/lib/branch/repository',()=>({listUserValidBranchAccess:m.grants}));
vi.mock('@/lib/services/historicalProductPayoutPreview',()=>({previewHistoricalProductPayouts:m.preview}));
import {GET} from './route';
const access={tenantId:'da1bbe10-94ab-42b3-88bf-76dd0905b201',userId:3,activeBranchId:7,roles:['manager'],isSuperAdmin:false};
const req=(q='expectedBranchId=7')=>new NextRequest('http://localhost/api/admin/hr/employee-ledger/historical-product-payouts?'+q);
beforeEach(()=>{vi.resetAllMocks();m.access.mockResolvedValue(access);m.branch.mockResolvedValue({userId:3,branchId:7,branchCode:'GLEEM',canViewReports:true});m.grants.mockResolvedValue([{branchId:7,canViewReports:true}]);m.preview.mockResolvedValue({applyEnabled:false,movements:[]});});
afterEach(()=>vi.unstubAllEnvs());
describe('historical product payout scoped review route',()=>{
 it('default-off gate does not even read source',async()=>{
  vi.stubEnv('HISTORICAL_PRODUCT_PAYOUT_PREVIEW_ENABLED','false');expect((await GET(req())).status).toBe(503);expect(m.preview).not.toHaveBeenCalled();
 });
 it('same signed treasury/HR actor and current Gleem branch can read only',async()=>{
  vi.stubEnv('HISTORICAL_PRODUCT_PAYOUT_PREVIEW_ENABLED','true');const r=await GET(req());expect(r.status).toBe(200);expect(m.preview).toHaveBeenCalledWith({tenantId:access.tenantId,branchId:7});expect((await r.json()).applyEnabled).toBe(false);
 });
 it('different branch, extra IDs, missing HR or cashier cannot inspect source',async()=>{
  vi.stubEnv('HISTORICAL_PRODUCT_PAYOUT_PREVIEW_ENABLED','true');expect((await GET(req('expectedBranchId=8'))).status).toBe(403);expect((await GET(req('expectedBranchId=7&documentId=100'))).status).toBe(403);
  m.access.mockResolvedValueOnce(access).mockResolvedValueOnce({...access,activeBranchId:8});expect((await GET(req())).status).toBe(403);
  m.access.mockResolvedValue({...access,roles:['cashier']});expect((await GET(req())).status).toBe(403);expect(m.preview).not.toHaveBeenCalled();
 });
});
