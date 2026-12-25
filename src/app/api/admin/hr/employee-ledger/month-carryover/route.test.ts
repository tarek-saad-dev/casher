import {NextRequest,NextResponse} from 'next/server';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({deny:false,calls:[] as any[],ordinary:0,tenant:'da1bbe10-94ab-42b3-88bf-76dd0905b201'}));
vi.mock('@/lib/api-auth',()=>({requireAdmin:async()=>h.deny?NextResponse.json({error:'denied'},{status:403}):{userId:1,tenantId:h.tenant},requirePageAccess:async()=>({userId:1,tenantId:h.tenant}),isAuthResult:(v:any)=>!!v?.userId}));
vi.mock('@/lib/branch/context',()=>({isActiveBranchContext:()=>true,requireBranchOperationAccess:async()=>({userId:1,tenantId:h.tenant,branchId:7}),branchAdminTenantScopeResponse:async()=>null}));
vi.mock('@/lib/branch/repository',()=>({listUserValidBranchAccess:async()=>[{branchId:7,canOperate:true}],listActiveBranches:async()=>[{branchId:7},{branchId:8}]}));
vi.mock('@/lib/db',()=>({sql:{Int:'int',UniqueIdentifier:'uuid'},getPool:async()=>({request:()=>{const q={input:()=>q,query:async()=>({recordset:[{EmpID:3,EmpName:'Fixture'}]})};return q;}})}));
vi.mock('@/platform/public',()=>({withUnitOfWork:(cb:any)=>cb({transaction:{}})}));
vi.mock('@/lib/services/employeeLedgerService',()=>({validateLedgerMonth:()=>null,getEmployeeMonthlyBranchBalance:async(_e:number,_b:number,m:string)=>m==='2026-12'?20:0}));
vi.mock('@/lib/businessDate',()=>({getCairoCalendarDate:()=> '2026-12-24'}));
vi.mock('@/lib/employeeLedgerConfig',()=>({isEmployeeLedgerDualWriteEnabled:()=>true}));
vi.mock('@/lib/services/productTargetWithdrawalPurpose',()=>({readProductWithdrawalPurpose:async()=>({available:true,options:[{postingId:51,invoiceId:100,date:'2026-12-20',remainingMinor:600}]})}));
vi.mock('@/lib/services/productTargetClaimRolloverService',()=>({productClaimSchemaAvailable:async()=>true,readProductClaimMovesForMonths:async()=>[],executeProductClaimRollover:async(scope:any,command:any)=>{h.calls.push({scope,command});return{success:true,amount:command.amountMinor/100,idempotentReplay:false}}}));
vi.mock('@/lib/services/productTargetLedgerService',()=>({ProductTargetLedgerError:class extends Error{}}));
vi.mock('@/lib/services/employeeMonthCarryoverService',()=>({MonthCarryoverError:class extends Error{},ordinaryMonthCarryoverCapacity:async()=>14,executeEmployeeMonthCarryover:async()=>{h.ordinary++;return{success:true,idempotentReplay:false}},reverseEmployeeMonthCarryover:async()=>({success:true})}));
import {GET,POST,PATCH} from './route';
const query='empId=3&branchId=7&sourceMonth=2026-12&destinationMonth=2027-01&purpose=product';
const req=(method:string,body:any)=>new NextRequest('http://local/api/admin/hr/employee-ledger/month-carryover',{method,body:JSON.stringify(body)});
const body={empId:3,branchId:7,sourceMonth:'2026-12',destinationMonth:'2027-01',amount:4,expectedSourceBalance:20,expectedDestinationBalance:0,requestKey:'da1bbe10-94ab-42b3-88bf-76dd0905b301',purpose:'product',creditPostingId:51,expectedRemainingMinor:600,reason:'fixture'};
beforeEach(()=>{vi.stubEnv('PRODUCT_TARGET_RELEASE_MODE','approved');vi.stubEnv('PRODUCT_TARGET_RELEASE_SCOPES_JSON',JSON.stringify([{tenantId:h.tenant,branchId:7}]));h.deny=false;h.calls=[];h.ordinary=0;vi.stubEnv('PRODUCT_TARGET_LEDGER_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED','true');vi.stubEnv('PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED','true')});
afterEach(()=>vi.unstubAllEnvs());
it('signed preview lists exact original claims and selected partial amount; no execute',async()=>{
 const first=await GET(new NextRequest('http://local/?'+query));expect((await first.json()).projection).toBeNull();
 const selected=await GET(new NextRequest('http://local/?'+query+'&creditPostingId=51&amount=4'));
 expect(await selected.json()).toMatchObject({selectedRemainingMinor:600,executionEnabled:true,projection:{amount:4,sourceAfter:16,destinationAfter:4}});expect(h.calls).toHaveLength(0);
});
it('denies unauthorized branch and admin rejection with no writer call',async()=>{
 expect((await POST(req('POST',{...body,branchId:8}))).status).toBe(403);h.deny=true;expect((await POST(req('POST',body))).status).toBe(403);expect(h.calls).toHaveLength(0);
});
it('only explicitly selected product purpose invokes typed command; ordinary remains independent',async()=>{
 expect((await POST(req('POST',{...body,creditPostingId:undefined}))).status).toBe(400);
 expect((await POST(req('POST',body))).status).toBe(201);
 expect(h.calls[0]).toMatchObject({scope:{tenantId:h.tenant,actorUserId:1,branchId:7},command:{creditPostingId:51,amountMinor:400,expectedRemainingMinor:600,employeeId:3}});
 expect((await POST(req('POST',{...body,purpose:'ordinary'}))).status).toBe(201);expect(h.ordinary).toBe(1);expect(h.calls).toHaveLength(1);
});
it('explicit reversal carries original move identity and amount, never generic cash',async()=>{
 expect((await PATCH(req('PATCH',{...body,originalMoveId:77,amountMinor:400}))).status).toBe(200);
 expect(h.calls[0].command).toMatchObject({originalMoveId:77,creditPostingId:51,amountMinor:400});
});

it('global flags do not open a different signed scope; paused exact scope retains preview/reversal',async()=>{
 vi.stubEnv('PRODUCT_TARGET_RELEASE_SCOPES_JSON',JSON.stringify([{tenantId:h.tenant,branchId:8}]));
 expect((await GET(new NextRequest('http://local/?'+query))).status).toBe(409);
 expect((await POST(req('POST',body))).status).toBe(409);
 expect((await PATCH(req('PATCH',{...body,originalMoveId:77,amountMinor:400}))).status).toBe(409);
 expect(h.calls).toHaveLength(0);
 expect((await POST(req('POST',{...body,purpose:'ordinary'}))).status).toBe(201);
 vi.stubEnv('PRODUCT_TARGET_RELEASE_SCOPES_JSON',JSON.stringify([{tenantId:h.tenant,branchId:7}]));
 vi.stubEnv('PRODUCT_TARGET_RELEASE_MODE','paused');
 expect((await GET(new NextRequest('http://local/?'+query))).status).toBe(200);
 expect((await PATCH(req('PATCH',{...body,originalMoveId:77,amountMinor:400}))).status).toBe(200);
});
