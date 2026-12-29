import {beforeAll,afterAll,beforeEach,describe,expect,it,vi} from 'vitest';
import sql from 'mssql';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {NextRequest,NextResponse} from 'next/server';
const staff=vi.hoisted(()=>({userId:7,activeBranchId:1,tenantId:'413d433e-f36b-1410-8820-009ec495c7e1'}));
const staffCookie=vi.hoisted(()=>({value:null as string|null}));
const auth=vi.hoisted(()=>({allow:true,extracted:true,stockFails:false,shiftOpen:true,deleteFails:false,mutationAllowed:true,paid:false}));
const treasuryPoster=vi.hoisted(()=>vi.fn(async()=>{throw Error('UNEXPECTED_TREASURY_POST_FOR_VOUCHER');}));
const postCommit=vi.hoisted(()=>vi.fn());
const treasuryRemover=vi.hoisted(()=>vi.fn(async(tx:sql.Transaction,input:{saleInvId:number;invType:'مبيعات'})=>{
  const {removeSaleCashMove}=await import('@/apps/treasury/internal/removeSaleCashMove');
  return removeSaleCashMove(tx,{} as import('@/platform/public').ActorContext,{tenantId:staff.tenantId,...input});
}));

vi.mock('@/lib/db',async()=>{
  const actual=await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {...actual,getPool:async()=>pool};
});
// Real signed staff cookie verification; substitute only the Next request jar.
vi.mock('next/headers',async(importOriginal)=>({
  ...await importOriginal<typeof import('next/headers')>(),
  cookies:async()=>({
    get:(name:string)=>name==='pos_session'&&staffCookie.value?{value:staffCookie.value}:undefined,
    delete:(name:string)=>{if(name==='pos_session')staffCookie.value=null;},
  }),
}));
import {encodeSessionPayload} from '@/lib/session';
const fixtureStaffToken=(overrides:Partial<Parameters<typeof encodeSessionPayload>[0]>={})=>encodeSessionPayload({
  UserID:7,UserName:'Fixture staff',UserLevel:'user',ActiveBranchID:1,ActiveBranchCode:'FIXTURE',
  BranchSessionVersion:1,TenantId:staff.tenantId,MembershipId:'77777777-7777-4777-8777-777777777777',
  iat:Math.floor(Date.now()/1000),...overrides,
});
vi.mock('@/lib/branch/operationalGates',()=>({
  resolveBranchDayAndShiftForWrite:async()=>auth.shiftOpen?{
    ok:true,branch:{branchId:1,branchCode:'FIXTURE',branchName:'Fixture'},
    day:{id:12,branchId:1,newDay:'2026-12-07'},
    shift:{id:13,branchId:1,businessDayId:12,userId:7},
  }:{ok:false,response:NextResponse.json({error:'shift closed'},{status:409})},
  lockOperationalWrite:async()=>{if(!auth.shiftOpen)throw Error('FIXTURE_SHIFT_CLOSED');},
  branchErrorResponse:()=>null,
}));
vi.mock('@/lib/branch/bookingQueueOwnership',()=>({isEmployeeEligibleForBranchBookings:async()=>true}));
vi.mock('@/lib/catalog/publicPackagesCatalog',()=>({listHomeVisitProIds:async()=>[]}));
vi.mock('@/lib/inventory/inventoryMutation.service',()=>({
  InventoryDomainError:class extends Error{},
  applySaleStockDecrements:async()=>{if(auth.stockFails)throw Error('FIXTURE_LATE_STOCK_FAILURE');},
  reverseSaleStockMovements:async()=>{if(auth.deleteFails)throw Error('FIXTURE_LATE_DELETE_FAILURE');return {nextGeneration:2};},
}));
vi.mock('@/lib/payroll/employee-target/employee-target-invoice-sync',()=>({enqueueTargetRecalcFromInvoiceSnapshots:async()=>[]}));
vi.mock('@/lib/posComposition',()=>({buildPosPortsForStaffUser:async()=>({tenantId:staff.tenantId,actor:{}})}));
vi.mock('@/lib/posSaleTreasuryComposition',async(importOriginal)=>({
  ...await importOriginal<typeof import('@/lib/posSaleTreasuryComposition')>(),
  buildSaleCashMovePoster:()=>treasuryPoster,buildSaleCashMoveRemover:()=>treasuryRemover,
  buildSaleCashMoveReplacer:()=>async()=>{throw Error('UNEXPECTED_RECEIPT_REPLACEMENT_FOR_SAME_MONEY');},
}));
vi.mock('@/apps/pos/internal/posSaleTreasuryMutationFlag',()=>({isPosSaleTreasuryMutationEnabled:()=>true}));
vi.mock('@/lib/permissions-server',()=>({
  getUserAccess:async()=>({roles:['fixture'],isSuperAdmin:false}),
  canAccessPath:async()=>auth.allow,
}));
// Commercial subscription/install gates are outside this financial fixture.
vi.mock('@/platform/commercial/tenantAccessGate',async(importOriginal)=>({
  ...await importOriginal<typeof import('@/platform/commercial/tenantAccessGate')>(),
  assertTenantSubscriptionActive:async()=>{},
  assertRouteAppEntitlement:async()=>{},
  assertTenantAppInstalled:async()=>{},
}));
vi.mock('@/apps/pos/internal/posSaleTreasuryFlag',()=>({isPosSaleTreasuryPostingEnabled:()=>!auth.paid}));
vi.mock('@/apps/pos/internal/salePostCommitEffects',()=>({runSalePostCommitEffects:postCommit}));
vi.mock('@/apps/pos/public',async()=>({
  createSale:(await import('@/apps/pos/application/createSale')).createSale,
  deleteSale:(await import('@/apps/pos/application/deleteSale')).deleteSale,
  getSaleSnapshot:(await import('@/apps/pos/internal/legacySaleRepository')).getInvoiceSnapshot,
  updateSale:(await import('@/apps/pos/application/updateSale')).updateSale,
  isPosPortEnabled:()=>auth.extracted,
}));
import {POST as salePost} from '@/app/api/sales/route';
import {POST as rewardIntentPost} from '@/app/api/public/cut-club/rewards/intent/route';
import {POST as rewardPurchasePost} from '@/app/api/public/cut-club/rewards/purchase/route';
import {GET as rewardVoucherGet} from '@/app/api/public/cut-club/rewards/voucher/route';
import {DELETE as saleDelete, PUT as salePut} from '@/app/api/sales/[id]/route';
import {GET as versionPreview} from '@/app/api/sales/[id]/versioned-reissue/route';
// The API authorization, user status and tenant membership checks run for real.
vi.mock('@/lib/branch',()=>({
  validateUserBranchAccess:async()=>({canOperate:true}),
  loadAndAuthorizeFinancialMutation:async(_user:number,entity:{id:number})=>{
    if(!auth.mutationAllowed)return {ok:false,response:NextResponse.json({error:'denied'},{status:403})};
    // Carry the same day and shift the real loader reads, so the route's
    // ownership-unchanged check (invoice branch transfer) compares like with like.
    const r=await pool.request().input('id',sql.Int,entity.id).query("SELECT BranchID,BusinessDayID,ShiftMoveID FROM dbo.TblinvServHead WHERE invID=@id AND invType=N'مبيعات'");
    return r.recordset.length?{ok:true,ownership:{branchId:r.recordset[0].BranchID,businessDayId:r.recordset[0].BusinessDayID??null,
      shiftMoveId:r.recordset[0].ShiftMoveID??null,businessDate:'2026-12-07'}}:
      {ok:false,response:NextResponse.json({error:'missing'},{status:404})};
  },
}));
import {GET as statusGet,POST as previewPost} from '@/app/api/pos/cut-club/staging-mode/route';
import {createSaleIdempotencyIntent,lookupCommittedSaleReplay,reserveSaleRequest,completeSaleRequest} from '../sales/saleRequestIdempotency.service';
vi.mock('server-only',()=>({}));
import {
  stageVoucherOnNewSale,reverseStagingClaimBeforeSaleDeletion,
  denyEditOfStagingClaimedSale, requireCutClubZeroPayment, denyCutClubReservedPayment, assertNoCutClubInternalPayment, assertVoucherInvoiceHasNoCollection, previewStagingVoucher,
} from '../cut-club/stagingInvoiceClaim';
const enabled=process.env.CI==='true'&&
  process.env.CUT_CLUB_CLAIM_EPHEMERAL_SQL==='1'&&
  process.env.CUT_CLUB_CLAIM_EPHEMERAL_HOST==='127.0.0.1';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const voucher='CUT-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
let pool:sql.ConnectionPool;
async function snapshot(){
  const r=await pool.request().query<{
    Voucher:string;UsedInvID:number|null;Claims:number;Applied:number;Logs:number;Invoices:number;
  }>(`
    SELECT
      (SELECT Status FROM dbo.TblClientInventory WHERE InventoryID=31) AS Voucher,
      (SELECT UsedInvID FROM dbo.TblClientInventory WHERE InventoryID=31) AS UsedInvID,
      (SELECT COUNT(*) FROM dbo.CutClubVoucherInvoiceClaim) AS Claims,
      (SELECT COUNT(*) FROM dbo.CutClubVoucherInvoiceClaim WHERE Status=N'APPLIED') AS Applied,
      (SELECT COUNT(*) FROM dbo.TblInventoryUsageLog) AS Logs,
      (SELECT COUNT(*) FROM dbo.TblinvServHead) AS Invoices
  `);
  return r.recordset[0];
}
async function attempt(opts:{
  invId:number;clientId?:number;benefit?:number;serviceId?:number;originalPrice?:number;throwAfter?:boolean;
  extraLine?:{serviceId:number;price:number;invType?:string};
}){
  const clientId=opts.clientId??7;
  const tx=new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    await new sql.Request(tx)
      .input('invId',sql.Int,opts.invId)
      .input('clientId',sql.Int,clientId)
      .input('serviceId',sql.Int,opts.serviceId??39)
      .input('afterPrice',sql.Decimal(18,2),opts.benefit??0)
      .input('originalPrice',sql.Decimal(18,2),opts.originalPrice??200)
      .query(`
        INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID)
          VALUES(@invId,N'مبيعات',@clientId,1);
        INSERT dbo.TblinvServDetail(invID,invType,ProID,SPrice,SPriceAfterDis,Qty)
          VALUES(@invId,N'مبيعات',@serviceId,@originalPrice,@afterPrice,1);
      `);
    if(opts.extraLine){
      await new sql.Request(tx).input('invId',sql.Int,opts.invId)
        .input('serviceId',sql.Int,opts.extraLine.serviceId)
        .input('price',sql.Decimal(18,2),opts.extraLine.price)
        .input('invType',sql.NVarChar(30),opts.extraLine.invType??'مبيعات')
        .query(`INSERT dbo.TblinvServDetail(invID,invType,ProID,SPrice,SPriceAfterDis,Qty)
          VALUES(@invId,@invType,@serviceId,200,@price,1);`);
    }
    const applied=await stageVoucherOnNewSale(tx,{
      trustedTenantId:tenant,trustedBranchId:1,
      trustedClientId:clientId,invoiceId:opts.invId,voucherCode:voucher,
    });
    if(opts.throwAfter)throw Error('SIMULATED_INVOICE_SAVE_FAILURE');
    await tx.commit();
    return applied;
  }catch(e){
    await tx.rollback().catch(()=>{});
    throw e;
  }
}
describe.skipIf(!enabled)('CUT CLUB staged voucher + invoice real SQL 2022 atomic acceptance',()=>{
  beforeAll(async()=>{
    const password=process.env.CUT_CLUB_CLAIM_EPHEMERAL_AGENT_PASSWORD;
    if(!password)throw Error('MISSING_EPHEMERAL_LOGIN');
    pool=await new sql.ConnectionPool({
      server:'127.0.0.1',port:1433,database:'last132_agent',
      user:'drvo_agent',password,
      options:{encrypt:false,trustServerCertificate:true},
      pool:{max:12,min:0,idleTimeoutMillis:5000},
    }).connect();
    process.env.SESSION_SECRET='disposable-ci-only-staff-cookie-secret';
    process.env.POS_SALE_IDEMPOTENCY_ENABLED='true';
    process.env.CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED='true';
    process.env.CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON=JSON.stringify([tenant+':1']);
    process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_ENABLED='true';
    process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_METHOD_ID='701';
    process.env.DECEMBER_EXAM_ZERO_PAYMENT_METHOD_ID='702';
    process.env.CUT_CLUB_AUTH_TENANT_ID=tenant;
    process.env.CUT_CLUB_AUTH_TENANT_CODE='CASHER_BOOT';
    process.env.CUT_CLUB_MEMBER_WALLET_ENABLED='true';
    process.env.CUT_CLUB_BFF_SHARED_KEY='disposable-pos-reward-lifecycle-bff-only';
    process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED='true';
    process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED='true';
    process.env.CUT_CLUB_STAGING_REWARD_BRANCH_ID='1';
    process.env.CUT_CLUB_STAGING_REWARD_APPROVED_BRANCHES_JSON=JSON.stringify([tenant+':1']);
    const h=await pool.request().query("SELECT CONVERT(varchar(64),HASHBYTES('SHA2_256',OBJECT_DEFINITION(OBJECT_ID(N'dbo.InsCashMoveSales'))),2) AS Hash");
    process.env.CUT_CLUB_STAGING_ZERO_TRIGGER_SHA256=h.recordset[0].Hash;
  });
  afterAll(async()=>{await pool?.close();});
  it.each([[true,true],[true,false],[false,true],[false,false]])('saves a fully discounted invoice at 0 with no payment rows and no Treasury post (extracted=%s, treasury off=%s)',async(extracted,paid)=>{
    auth.extracted=extracted;auth.paid=paid;treasuryPoster.mockClear();
    const send=(p:Record<string,unknown>)=>salePost(new NextRequest('http://localhost/api/sales',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)}));
    const body={requestId:randomUUID(),clientId:7,items:[{proId:39,empId:7,sPrice:200,qty:1,dis:100,disVal:200,bonus:30}],
      grandTotal:0,payCash:0,payVisa:0,paymentAllocations:[],paymentMethodId:1,notes:'fixture zero total'};
    // The reserved no-collection methods, a missing method and money on a zero invoice are refused.
    for(const bad of [{paymentMethodId:701},{paymentMethodId:702},{paymentMethodId:null},{paymentMethodId:999},{paymentAllocations:[{paymentMethodId:1,amount:10}]}]){
      const r=await send({...body,requestId:randomUUID(),...bad});expect(r.status).toBe(400);
    }
    const created=await send(body);
    expect(created.status).toBe(201);const id=(await created.json()).invID;
    const row=(await pool.request().input('id',sql.Int,id).query(`SELECT
      (SELECT GrandTotal FROM dbo.TblinvServHead WHERE invID=@id AND invType=N'مبيعات') GrandTotal,
      (SELECT PaymentMethodID FROM dbo.TblinvServHead WHERE invID=@id AND invType=N'مبيعات') Method,
      (SELECT COUNT(*) FROM dbo.TblinvServPayment WHERE invID=@id AND invType=N'مبيعات') PayRows,
      (SELECT ISNULL(SUM(GrandTolal),0) FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات') Cash`)).recordset[0];
    expect(Number(row.GrandTotal)).toBe(0);expect(row.Method).toBe(1);expect(row.PayRows).toBe(0);expect(Number(row.Cash)).toBe(0);
    expect(treasuryPoster).not.toHaveBeenCalled();
  });
  it('actual same-ID versioned reissue preserves receipt and ledger, replay is idempotent in both paths',async()=>{
    auth.paid=true;
    for(const extracted of [true,false]){
      auth.extracted=extracted;
      const body={requestId:randomUUID(),clientId:7,items:[{proId:39,empId:7,sPrice:200,qty:1,dis:0,disVal:0,bonus:0}],grandTotal:200,payCash:200,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:200}],paymentMethodId:1,notes:'fixture version reissue'};
      const created=await salePost(new NextRequest('http://localhost/api/sales',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
      expect(created.status).toBe(201);const id=(await created.json()).invID;
      const params={params:Promise.resolve({id:String(id)})};
      const snapshot=async()=>(await pool.request().input('id',sql.Int,id).query(`SELECT
        (SELECT COUNT(*) FROM dbo.TblinvServHead WHERE invID=@id AND invType=N'مبيعات') Heads,
        (SELECT COUNT(*) FROM dbo.TblinvServDetail WHERE invID=@id AND invType=N'مبيعات') Lines,
        (SELECT COUNT(*) FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات') CashRows,
        (SELECT SUM(GrandTolal) FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات') Cash,
        (SELECT MIN(ID) FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات') CashId,
        (SELECT CONVERT(char(10),invDate,23) FROM dbo.TblinvServHead WHERE invID=@id AND invType=N'مبيعات') InvoiceDate`)).recordset[0];
      const before=await snapshot();
      const preview=await versionPreview(new NextRequest('http://localhost/api/sales/'+id+'/versioned-reissue'),params);
      expect(preview.status).toBe(200);const p=await preview.json();
      const reissue={...body,correctionMode:'same_money_reissue',versionRequestId:randomUUID(),expectedRevisionToken:p.revisionToken,reason:'same money exact version'};
      const save=(v:Record<string,unknown>)=>salePut(new NextRequest('http://localhost/api/sales/'+id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(v)}),params);
      // Exact reissue must not even call stock mutation handlers.
      auth.stockFails=true;auth.deleteFails=true;
      let first;try{first=await save(reissue);}finally{auth.stockFails=false;auth.deleteFails=false;}
      expect(first.status).toBe(200);const result=await first.json();
      expect(result).toMatchObject({invID:id,versionedReissue:true,revision:p.revisionAfter,ledgerStable:true});
      expect(await snapshot()).toEqual(before);
      const replay=await save(reissue);expect(replay.status).toBe(200);expect(await replay.json()).toMatchObject({invID:id,replayed:true,auditId:result.auditId,revision:p.revisionAfter});
      expect((await save({...reissue,versionRequestId:randomUUID()})).status).toBe(409);
      const events=await pool.request().input('audit',sql.BigInt,result.auditId).query(`SELECT ReasonCode,NewData FROM dbo.TblInvoiceCorrectionEvent WHERE SourceAuditId=@audit`);
      expect(events.recordset).toHaveLength(1);expect(events.recordset[0].ReasonCode).toBe('same_money_reissue');
      expect(JSON.parse(events.recordset[0].NewData).version).toMatchObject({revisionBefore:p.revisionBefore,revisionAfter:p.revisionAfter,noMutation:true,sameReceiptVerified:true,ledgerStable:true});
      const nextP=await versionPreview(new NextRequest('http://localhost/api/sales/'+id+'/versioned-reissue'),params);
      expect(nextP.status).toBe(200);const next=await nextP.json();
      const changed=await save({...reissue,versionRequestId:randomUUID(),expectedRevisionToken:next.revisionToken,items:[{...body.items[0],proId:22}],reason:'change service same money'});
      expect(changed.status).toBe(200);expect(await changed.json()).toMatchObject({invID:id,versionedReissue:true,revision:next.revisionAfter,ledgerStable:false});
      expect(await snapshot()).toEqual(before);
    }
  });
  it('actual normal receipt refund and explicit new-ID reentry reconcile and replay in both POS paths',async()=>{
    auth.paid=true;
    for(const extracted of [true,false]){
      auth.extracted=extracted;
      const body={requestId:randomUUID(),clientId:7,items:[{proId:39,empId:7,sPrice:200,qty:1,dis:0,disVal:0,bonus:0}],grandTotal:200,payCash:200,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:200}],paymentMethodId:1,notes:'fixture explicit re-entry'};
      const send=(data:Record<string,unknown>)=>salePost(new NextRequest('http://localhost/api/sales',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}));
      const created=await send(body);expect(created.status).toBe(201);const oldId=(await created.json()).invID;
      const cancel=await saleDelete(new NextRequest('http://localhost/api/sales/'+oldId,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({reason:'fixture exact refund',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:200}]})}),{params:Promise.resolve({id:String(oldId)})});
      expect(cancel.status).toBe(200);
      const evt=await pool.request().input('invoice',sql.Int,oldId).input('tenant',sql.UniqueIdentifier,tenant).query(`SELECT TOP 1 CorrectionEventId FROM dbo.TblInvoiceCorrectionEvent WHERE InvoiceId=@invoice AND TenantId=@tenant AND Disposition=N'refund' ORDER BY OccurredAt DESC,SourceAuditId DESC`);
      const event=String(evt.recordset[0].CorrectionEventId);
      const before=(await pool.request().query(`SELECT COUNT(*) AS n FROM dbo.TblinvServHead`)).recordset[0].n;
      const replacement={...body,requestId:randomUUID(),replacementCorrectionEventId:event};
      expect((await send({...replacement,requestId:randomUUID(),items:[{...body.items[0],proId:22}]})).status).toBe(409);
      expect((await pool.request().query('SELECT COUNT(*) AS n FROM dbo.TblinvServHead')).recordset[0].n).toBe(before);
      const made=await send(replacement);expect(made.status).toBe(201);
      const newId=(await made.json()).invID;expect(newId).not.toBe(oldId);
      const replay=await send(replacement);expect(replay.status).toBe(200);expect(await replay.json()).toMatchObject({invID:newId,replayed:true});
      expect((await send({...replacement,requestId:randomUUID()})).status).toBe(409);
      const link=await pool.request().input('event',sql.UniqueIdentifier,event).query('SELECT NewInvoiceId,ReconciledCashTotal FROM dbo.TblInvoiceCorrectionReplacement WHERE CorrectionEventId=@event');
      expect(link.recordset).toEqual([{NewInvoiceId:newId,ReconciledCashTotal:200}]);
      const cash=await pool.request().input('oldId',sql.Int,oldId).input('newId',sql.Int,newId).query(`SELECT SUM(c.GrandTolal) AS Net FROM dbo.TblCashMove c WHERE (c.invID IN(@oldId,@newId) AND c.invType=N'مبيعات') OR c.ReversalOfCashMoveId IN(SELECT ID FROM dbo.TblCashMove WHERE invID=@oldId AND invType=N'مبيعات')`);
      expect(cash.recordset[0].Net).toBe(200);
    }
  });

  it('editing a paid invoice total confirms once, posts the refund / extra collection, and a later cancel returns the net',async()=>{
    auth.paid=true;
    for(const extracted of [true,false]){
      auth.extracted=extracted;
      const body={requestId:randomUUID(),clientId:7,items:[{proId:39,empId:7,sPrice:200,qty:1,dis:0,disVal:0,bonus:0}],grandTotal:200,payCash:200,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:200}],paymentMethodId:1,notes:'fixture edit difference'};
      const created=await salePost(new NextRequest('http://localhost/api/sales',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
      expect(created.status).toBe(201);const id=(await created.json()).invID;
      const params={params:Promise.resolve({id:String(id)})};
      const put=(v:Record<string,unknown>)=>salePut(new NextRequest('http://localhost/api/sales/'+id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(v)}),params);
      const state=async()=>(await pool.request().input('id',sql.Int,id).input('s',sql.NVarChar(20),String(id)).query(`SELECT
        (SELECT GrandTotal FROM dbo.TblinvServHead WHERE invID=@id AND invType=N'مبيعات') Total,
        (SELECT SUM(PayValue) FROM dbo.TblinvServPayment WHERE invID=@id AND invType=N'مبيعات') Paid,
        (SELECT SUM(c.GrandTolal) FROM dbo.TblCashMove c WHERE (c.invID=@id AND c.invType=N'مبيعات')
          OR c.ID IN(SELECT CashMoveId FROM dbo.TreasuryMovementRegistry WHERE SourceRef IN(N'pos-correction-diff:'+@s,N'pos-correction-diff:'+@s+N':reverse',N'pos-correction-refund:'+@s))) Net,
        (SELECT SUM(GrandTolal) FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات' AND ISNULL(IsReversed,0)=0) Original`)).recordset[0];
      const edit={...body,reason:'fixture 30 percent discount',dis:30,disVal:60,subTotal:200,grandTotal:140,payCash:140,paymentAllocations:[{paymentMethodId:1,amount:140}]};
      const ask=await put(edit);expect(ask.status).toBe(409);
      const askBody=await ask.json();
      expect(askBody).toMatchObject({code:'PAYMENT_DIFFERENCE_CONFIRM',paymentDifference:{direction:'refund',amount:60}});
      expect(await state()).toMatchObject({Total:200,Paid:200,Net:200});
      expect((await put({...edit,paymentDifferenceConfirmed:{direction:'refund',amount:50}})).status).toBe(409);
      expect((await put({...edit,paymentAllocations:[{paymentMethodId:2,amount:140}],paymentDifferenceConfirmed:{direction:'refund',amount:60}})).status).toBe(409);
      const done=await put({...edit,paymentDifferenceConfirmed:{direction:'refund',amount:60}});
      expect(done.status).toBe(200);
      expect(await state()).toMatchObject({Total:140,Paid:140,Net:140,Original:200});
      const raise={...edit,reason:'fixture remove discount',dis:0,disVal:0,grandTotal:200,payCash:200,paymentAllocations:[{paymentMethodId:1,amount:200}]};
      const ask2=await put(raise);expect(ask2.status).toBe(409);
      expect(await ask2.json()).toMatchObject({paymentDifference:{direction:'collect',amount:60}});
      expect((await put({...raise,paymentDifferenceConfirmed:{direction:'collect',amount:60}})).status).toBe(200);
      expect(await state()).toMatchObject({Total:200,Paid:200,Net:200,Original:200});
      // Same-money edit after a difference still passes the receipt checks.
      expect((await put({...raise,reason:'fixture same money',items:[{...body.items[0],empId:7}]})).status).toBe(200);
      const lower={...edit,reason:'fixture lower again'};
      expect((await put({...lower,paymentDifferenceConfirmed:{direction:'refund',amount:60}})).status).toBe(200);
      const cancel=await saleDelete(new NextRequest('http://localhost/api/sales/'+id,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({reason:'fixture cancel after edits',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:140}]})}),params);
      expect(cancel.status).toBe(200);
      expect((await state()).Net).toBe(0);
    }
  });

  beforeEach(async()=>{
    auth.allow=true;auth.extracted=true;auth.stockFails=false;auth.shiftOpen=true;auth.deleteFails=false;auth.mutationAllowed=true;auth.paid=false;
    staffCookie.value=fixtureStaffToken();
    treasuryPoster.mockClear();postCommit.mockClear();treasuryRemover.mockClear();
    await pool.request().query(`
      DELETE FROM dbo.ReferralProgramCreditRestoration;
      DELETE FROM dbo.ReferralProgramCreditSpend;
      DELETE FROM dbo.TblReferralDiscountVoucher;
      DELETE FROM dbo.ReferralProgramAllocation;
      DELETE FROM dbo.TblReferralVisitClaim;
      DELETE FROM dbo.TblReferralCustomerCode;
      DELETE FROM dbo.ReferralProgramLifecycleEvent;
      DELETE FROM dbo.ReferralProgramDraftVersion;
      DELETE FROM dbo.TblSensitiveActionAuditLog;
      DELETE FROM dbo.TreasuryMovementRegistry;
      DELETE FROM dbo.TblLoyaltyPointLedger;
      DELETE FROM dbo.TblPosSaleRequest;
      DELETE FROM dbo.TblCashMove;
      DELETE FROM dbo.TblinvServPayment;
      DELETE FROM dbo.TblInventoryUsageLog;
      DELETE FROM dbo.CutClubVoucherInvoiceClaim;
      DELETE FROM dbo.TblinvServDetail;
      DELETE FROM dbo.TblinvServHead;
      DELETE FROM dbo.CutClubRewardIntent;
      DELETE FROM dbo.CutClubRewardCommand;
      DELETE FROM dbo.TblClientInventory WHERE InventoryID<>31;
      UPDATE dbo.TblClient SET Mobile='01000000000' WHERE ClientID=7;
      UPDATE dbo.CutClubMemberAccount SET AccessStatus='ENABLED',LinkStatus='ACTIVE',LegacyClientID=7;
      UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=NULL,ExpiresAtUtc=DATEADD(MINUTE,30,SYSUTCDATETIME());
      UPDATE dbo.TblClientLoyalty SET PointsBalance=500,LifetimeEarnedPoints=500,IsActive=1 WHERE ClientID=7;
      UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=1,PriceCoins=200 WHERE ItemID=15;
      UPDATE dbo.TblClientInventory
      SET Status=N'ACTIVE',UsedInvID=NULL,UsedAt=NULL WHERE InventoryID=31;
    `);
  });
  it.each(['legacy','extracted'] as const)('rejects dynamic quote stacking in the %s writer before allocating or writing an invoice',async(writer)=>{
    const {executeLegacySaleCreateTransaction}=await import('@/apps/pos/internal/legacySaleCreateAdapter');
    const {executeInRouteSaleCreateTransaction}=await import('@/lib/sales/legacyRouteSaleCreate');
    const {computeInvoiceItemsTotals}=await import('@/lib/sales/service-line-totals');
    const items=[{proId:39,empId:7,sPrice:200,qty:1,dis:100,disVal:200,bonus:0,notes:'fixture'}];
    const input={tenantId:tenant,clientId:7,branchId:1,businessDayId:12,shiftMoveID:13,
      invDate:'2026-12-07',userID:7,items,notes:'fixture',payCash:0,payVisa:0,
      paymentAllocations:[],activeAllocations:[],isSplitPayment:false,headerPaymentMethodId:701,
      splitCfg:{clearingMethodId:999} as Parameters<typeof executeInRouteSaleCreateTransaction>[1]['splitCfg'],
      computed:computeInvoiceItemsTotals(items.map(i=>({sPrice:i.sPrice,qty:i.qty,bonus:i.bonus,discountPercent:i.dis,discountValue:i.disVal})),{}),
      cutClubVoucherCode:voucher};
    const execute=writer==='legacy'?executeInRouteSaleCreateTransaction:executeLegacySaleCreateTransaction;
    const before=await snapshot();
    for(const quote of [null,undefined,{}, {kind:'CREDIT_REDEMPTION',amountMinor:2000},
      {kind:'VOUCHER_REDEMPTION',discountBps:2000}]){
      const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try{
        await expect(execute(tx,{...input,dynamicReferralQuote:quote})).rejects.toThrow('CUT_CLUB_VOUCHER_DISCOUNT_CONFLICT');
      }finally{await tx.rollback();}
      expect(await snapshot()).toEqual(before);
    }
    expect(treasuryPoster).not.toHaveBeenCalled();
  });
  it.each([true,false])('executes dynamic first-visit award through actual POST /api/sales (extracted=%s)',async(extracted)=>{
    auth.extracted=extracted;auth.paid=true;
    const {permanentReferralPreset}=await import('@/lib/referrals/programRules');
    const {saveReferralDraft}=await import('@/lib/referrals/programDraftRepository');
    const {changeProgramLifecycle}=await import('@/lib/referrals/programLifecycleRepository');
    const {previewDisposableReferralProgram}=await import('@/lib/referrals/programSelectionFixtureRepository');
    const {disposableReferralQuote}=await import('@/lib/referrals/programSaleFixtureTransaction');
    const code='CUT-1123456789ABCDEF01234567';
    const flags=['REFERRAL_EPHEMERAL_SQL','DECEMBER_EPHEMERAL_SQL','CUT_CLUB_EPHEMERAL_SQL',
      'REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT'] as const;
    const env={
      ...Object.fromEntries(flags.map(k=>[k,'1'])),
      CUT_CLUB_EPHEMERAL_HOST:'127.0.0.1',POS_REFERRAL_CHECKOUT_ENABLED:'true',
      POS_REFERRAL_REVERSAL_ENABLED:'true',POS_REFERRAL_REDEEM_ENABLED:'true',REFERRAL_PROGRAM_DRAFTS_ENABLED:'true',REFERRAL_PROGRAM_LIFECYCLE_ENABLED:'true',
      REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED:'true',REFERRAL_POS_PREVIEW_ORIGIN:'http://localhost',REFERRAL_DISPOSABLE_DYNAMIC_CREDIT:'1',REFERRAL_DISPOSABLE_DYNAMIC_COINS:'1',
    };
    const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
    Object.assign(process.env,env);
    try{
      // Seed one fully paid historical visit for referrer only.
      await pool.request().input('tenant',sql.UniqueIdentifier,tenant).input('code',sql.NVarChar(32),code).query(`
        INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,GrandTotal,Payment,PayDue,SubTotal,Dis,DisVal)
         VALUES(4900,N'مبيعات',7,1,200,200,0,200,0,0);
        INSERT dbo.TblinvServPayment(invID,invType,PayValue,PaymentMethodID) VALUES(4900,N'مبيعات',200,1);
        INSERT dbo.TblReferralCustomerCode(TenantId,ReferrerClientID,Code,ActivatedAtUtc) VALUES(@tenant,7,@code,SYSUTCDATETIME());`);
      const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
      const saved=await saveReferralDraft(tenant,7,{programId:null,expectedVersion:0,name:'Disposable dynamic POS award',
        rules:{...rules,friendDiscountBps:4000,reward:{kind:'PER_REFERRAL',unit:'VOUCHER_BPS',amount:3000}}});
      await changeProgramLifecycle(tenant,7,{programId:saved.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
      const items=[{proId:39,empId:7,sPrice:200,qty:1,dis:0,disVal:0,bonus:0,notes:'fixture'}];
      const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      let quote;
      try{
        const selected=await previewDisposableReferralProgram(tx,{tenantId:tenant,clientId:8,branchId:1,code,lines:items});
        if(selected.kind!=='MATCH')throw Error('EXPECTED_DYNAMIC_POS_MATCH');
        quote=disposableReferralQuote(selected);await tx.commit();
      }catch(e){await tx.rollback().catch(()=>{});throw e;}
      const {POST:dynamicPreview}=await import('@/app/api/pos/referrals/dynamic-preview/route');
      const {parseDisposableDynamicCheckoutResponse}=await import('@/lib/referrals/dynamicPosPreviewContract');
      const preview=()=>dynamicPreview(new NextRequest('http://localhost/api/pos/referrals/dynamic-preview',{
        method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},
        body:JSON.stringify({clientId:8,code,items:items.map(i=>({proId:i.proId,sPrice:i.sPrice,qty:i.qty,bonus:i.bonus}))})}));
      delete process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT;
      const diagnostic=await preview();expect(diagnostic.status).toBe(200);
      expect(await diagnostic.json()).toMatchObject({checkoutAvailable:false});
      process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT='1';
      const admitted=await preview();expect(admitted.status).toBe(200);
      expect(parseDisposableDynamicCheckoutResponse(await admitted.json())).toEqual(quote);
      const body={requestId:'64dd372b-cc2f-46e9-9c6b-aee873199402',clientId:8,items,notes:'fixture',
        referralCode:code,dynamicReferralQuote:quote,dis:0,disVal:0,grandTotal:120,payCash:120,payVisa:0,
        paymentAllocations:[{paymentMethodId:1,amount:120}]};
      const send=(p:Record<string,unknown>)=>salePost(new NextRequest('http://localhost/api/sales',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)}));
      const financial=async()=> (await pool.request().query(`
        SELECT (SELECT COUNT(*) FROM dbo.TblinvServHead WHERE ClientID=8) Invoices,
          (SELECT COUNT(*) FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=8) Claims,
          (SELECT COUNT(*) FROM dbo.ReferralProgramAllocation WHERE ReferrerClientID=7) Awards,
          (SELECT COUNT(*) FROM dbo.TblReferralDiscountVoucher WHERE ReferrerClientID=7) Vouchers,
          (SELECT COUNT(*) FROM dbo.TblPosSaleRequest) Requests,
          (SELECT COUNT(*) FROM dbo.TblCashMove WHERE ISNULL(IsReversed,0)=0 AND ReversalOfCashMoveId IS NULL) CashRows,
          (SELECT COUNT(*) FROM dbo.TblinvServPayment) PaymentRows`)).recordset[0];
      const before=await financial();
      expect(before).toEqual({Invoices:0,Claims:0,Awards:0,Vouchers:0,Requests:0,CashRows:0,PaymentRows:1});
      delete process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT;
      expect((await send(body)).status).toBe(503);
      process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT='1';
      const {dynamicReferralQuote:omittedQuote,...legacyRequest}=body;
      expect(omittedQuote).toEqual(quote);
      const fixedFallback=await send({...legacyRequest,grandTotal:100,payCash:100,paymentAllocations:[{paymentMethodId:1,amount:100}]});
      expect(fixedFallback.status).toBe(409);expect((await fixedFallback.json()).code).toBe('DYNAMIC_QUOTE_REQUIRED');
      expect(await financial()).toEqual(before);
      delete process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT;
      try{
        const previewOnlyFallback=await send({...legacyRequest,grandTotal:100,payCash:100,paymentAllocations:[{paymentMethodId:1,amount:100}]});
        expect(previewOnlyFallback.status).toBe(409);expect((await previewOnlyFallback.json()).code).toBe('DYNAMIC_QUOTE_REQUIRED');
        expect(await financial()).toEqual(before);
      }finally{process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT='1';}
      const tampered=await send({...body,dynamicReferralQuote:{...quote,awardUnits:1}});
      expect(tampered.status).toBe(409);expect((await tampered.json()).code).toBe('DYNAMIC_QUOTE_CHANGED');
      expect((await send({...body,paymentAllocations:[{paymentMethodId:1,amount:119}]})).status).toBe(400);
      expect(await financial()).toEqual(before);
      auth.stockFails=true;
      try{expect((await send(body)).status).toBe(500);}finally{auth.stockFails=false;}
      expect(await financial()).toEqual(before);
      // Test the scoped staging policy using ONLY the existing disposable SQL
      // connection mocked above. Never connect to shared staging or production.
      const pilotAction=async<T>(action:()=>Promise<T>,scope=tenant+':1',synthetic=true):Promise<T>=>{
        if(!enabled||process.env.DB_SERVER||process.env.CLOUD_DB_SERVER||process.env.LOCAL_DB_SERVER)throw Error('UNSAFE_PILOT_FIXTURE');
        const identity=(await pool.request().query("SELECT DB_NAME() db,SUSER_SNAME() login")).recordset[0];
        expect(identity).toEqual({db:'last132_agent',login:'drvo_agent'});
        const pilotEnv={REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT:'0',REFERRAL_STAGING_VOUCHER_PILOT:'1',
          REFERRAL_STAGING_VOUCHER_PILOT_SCOPE:scope,REFERRAL_STAGING_VOUCHER_PILOT_UNTIL:new Date(Date.now()+3600000).toISOString(),
          DB_SERVER:'127.0.0.1',DB_PORT:'14330',DB_DATABASE:'last132_agent',DB_USER:'drvo_agent',
          CLOUD_DB_SERVER:'127.0.0.1',CLOUD_DB_PORT:'14330',CLOUD_DB_NAME:'last132_agent',CLOUD_DB_USER:'drvo_agent'};
        const prior=Object.fromEntries(Object.keys(pilotEnv).map(k=>[k,process.env[k]]));
        try{
          if(synthetic)await pool.request().input('tenant',sql.UniqueIdentifier,tenant).query("UPDATE dbo.Tenant SET Code=N'DRVO_0123456789',Name=N'CUT248-HTTP-0123456789AB' WHERE TenantId=@tenant");
          Object.assign(process.env,pilotEnv);
          return await action();
        }finally{
          for(const [key,value] of Object.entries(prior)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
          if(synthetic)await pool.request().input('tenant',sql.UniqueIdentifier,tenant).query("UPDATE dbo.Tenant SET Code=N'CASHER_BOOT',Name=N'Disposable fixture' WHERE TenantId=@tenant");
        }
      };
      const {parseStagingVoucherPilotResponse}=await import('@/lib/referrals/dynamicPosPreviewContract');
      const {GET:pilotWalletGet}=await import('@/app/api/pos/referrals/wallet/route');
      const {parseUnifiedPosWallet:parsePilotWallet}=await import('@/lib/referrals/posUnifiedWallet');
      const getPilotWallet=(clientId:number)=>pilotWalletGet(new NextRequest('http://localhost/api/pos/referrals/wallet?mode=unified-staging&clientId='+clientId));
      expect((await getPilotWallet(7)).status).toBe(503);
      expect((await pilotAction(()=>getPilotWallet(7),tenant+':2')).status).toBe(503);
      expect((await pilotAction(()=>send(body),tenant+':2')).status).toBe(503);
      expect((await pilotAction(()=>send(body),tenant+':1',false)).status).toBe(503);
      expect(await financial()).toEqual(before);
      await pilotAction(async()=>{
        const priced=await preview();expect(priced.status).toBe(200);
        const raw=await priced.json();expect(parseStagingVoucherPilotResponse(raw)).toEqual(quote);
        expect(parseDisposableDynamicCheckoutResponse(raw)).toBeNull();
        const wallet=await getPilotWallet(7);expect(wallet.status).toBe(200);
        expect(parsePilotWallet(await wallet.json(),7,false,true)).toMatchObject({creditCheckoutAvailable:false,vouchers:[]});
        auth.stockFails=true;
        try{expect((await send(body)).status).toBe(500);}finally{auth.stockFails=false;}
      });
      expect(await financial()).toEqual(before);
      const posted=await pilotAction(()=>send(body));expect(posted.status).toBe(201);
      const result=await posted.json();expect(result.invID).toBeGreaterThan(4900);
      const replay=await pilotAction(()=>send(body));expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({invID:result.invID,replayed:true});
      expect(await financial()).toEqual({Invoices:1,Claims:1,Awards:1,Vouchers:1,Requests:1,CashRows:1,PaymentRows:2});
      const evidence=(await pool.request().input('invoice',sql.Int,result.invID).query(`
        SELECT h.SubTotal,h.Dis,h.DisVal,h.GrandTotal,p.PayValue,a.RewardUnit,a.AwardUnits,v.DiscountPercent,v.Status
        FROM dbo.TblinvServHead h JOIN dbo.TblinvServPayment p ON p.invID=h.invID AND p.invType=h.invType
        JOIN dbo.ReferralProgramAllocation a ON a.InvoiceID=h.invID
        JOIN dbo.TblReferralDiscountVoucher v ON v.TenantId=a.TenantId AND v.AllocationClaimID=a.ClaimID
        WHERE h.invID=@invoice`)).recordset[0];
      expect(evidence).toEqual({SubTotal:200,Dis:40,DisVal:80,GrandTotal:120,PayValue:120,
        RewardUnit:'VOUCHER_BPS',AwardUnits:'3000',DiscountPercent:30,Status:'ACTIVE'});
      expect(treasuryPoster).not.toHaveBeenCalled();
      // Use the newly issued program voucher, not a seeded legacy 20% voucher.
      const issued=(await pool.request().query("SELECT VoucherID,ExpiresAtUtc FROM dbo.TblReferralDiscountVoucher WHERE ReferrerClientID=7")).recordset[0];
      const voucherId=Number(issued.VoucherID);
      const spend={requestId:'f194d223-6bca-4d21-9aec-8e53f9dbf222',clientId:7,items,notes:'fixture dynamic voucher',
        referralVoucherId:voucherId,dynamicReferralQuote:{kind:'VOUCHER_REDEMPTION',discountBps:3000},
        dis:0,disVal:0,grandTotal:140,payCash:140,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:140}]};
      const voucherState=async()=> (await pool.request().input('voucher',sql.BigInt,voucherId)
        .query('SELECT Status,UsedInvID,ExpiresAtUtc FROM dbo.TblReferralDiscountVoucher WHERE VoucherID=@voucher')).recordset[0];
      const unspent=await voucherState();
      const beforeSpend=await financial();
      expect((await send({...spend,clientId:8})).status).toBe(409);
      expect((await send({...spend,dynamicReferralQuote:{kind:'VOUCHER_REDEMPTION',discountBps:2000}})).status).toBe(409);
      expect((await send({...spend,paymentAllocations:[{paymentMethodId:1,amount:139}]})).status).toBe(400);
      auth.stockFails=true;
      try{expect((await send(spend)).status).toBe(500);}finally{auth.stockFails=false;}
      expect(await voucherState()).toEqual(unspent);
      expect(await financial()).toEqual(beforeSpend);
      const pilotWallet=await pilotAction(()=>getPilotWallet(7));expect(pilotWallet.status).toBe(200);
      expect(parsePilotWallet(await pilotWallet.json(),7,false,true)).toMatchObject({creditCheckoutAvailable:false,
        vouchers:[{voucherId,discountBps:3000,source:'PROGRAM',redemptionEnabled:true}]});
      await pilotAction(async()=>{
        expect((await send({...spend,clientId:8})).status).toBe(409);
        expect((await send({...spend,dynamicReferralQuote:{kind:'VOUCHER_REDEMPTION',discountBps:2000}})).status).toBe(409);
        auth.stockFails=true;
        try{expect((await send(spend)).status).toBe(500);}finally{auth.stockFails=false;}
      });
      expect(await voucherState()).toEqual(unspent);
      expect(await financial()).toEqual(beforeSpend);
      const redeemed=await pilotAction(()=>send(spend));expect(redeemed.status).toBe(201);
      const receipt=await redeemed.json();
      expect(await voucherState()).toEqual({Status:'USED',UsedInvID:receipt.invID,ExpiresAtUtc:issued.ExpiresAtUtc});
      const repeated=await pilotAction(()=>send(spend));expect(repeated.status).toBe(200);
      const afterPilotSpend=await pilotAction(()=>getPilotWallet(7));expect(afterPilotSpend.status).toBe(200);
      expect(parsePilotWallet(await afterPilotSpend.json(),7,false,true).vouchers).toEqual([]);
      expect(await repeated.json()).toMatchObject({invID:receipt.invID,replayed:true});
      expect((await send({...spend,requestId:'a2b27986-4aaa-4bf2-8fdc-8971b068aab1'})).status).toBe(409);
      const payment=(await pool.request().input('invoice',sql.Int,receipt.invID).query(`
        SELECT h.SubTotal,h.Dis,h.DisVal,h.GrandTotal,p.PayValue
        FROM dbo.TblinvServHead h JOIN dbo.TblinvServPayment p ON p.invID=h.invID AND p.invType=h.invType
        WHERE h.invID=@invoice`)).recordset[0];
      expect(payment).toEqual({SubTotal:200,Dis:30,DisVal:60,GrandTotal:140,PayValue:140});
      const cancel=()=>saleDelete(new NextRequest('http://localhost/api/sales/'+receipt.invID,{
        method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({reason:'fixture dynamic voucher refund',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:140}]})}),
        {params:Promise.resolve({id:String(receipt.invID)})});
      auth.deleteFails=true;
      try{expect((await cancel()).status).toBe(500);}finally{auth.deleteFails=false;}
      expect(await voucherState()).toMatchObject({Status:'USED',UsedInvID:receipt.invID});
      const cancelled=await cancel();expect(cancelled.status).toBe(200);
      const cashReversalProof=await pool.request().input('invoice',sql.Int,receipt.invID).query(`SELECT o.GrandTolal AS Original,r.GrandTolal AS Reversal,o.IsReversed FROM dbo.TblCashMove o JOIN dbo.TblCashMove r ON r.ReversalOfCashMoveId=o.ID WHERE o.invID=@invoice AND o.invType=N'مبيعات'`);
      expect(cashReversalProof.recordset).toEqual([{Original:140,Reversal:-140,IsReversed:true}]);
      expect(await voucherState()).toEqual(unspent);
      expect(await financial()).toMatchObject({Invoices:1,Claims:1,Awards:1,Vouchers:1,CashRows:1,PaymentRows:2});
      expect((await cancel()).status).toBe(404);
      const reissued=await send({...spend,requestId:'a2b27986-4aaa-4bf2-8fdc-8971b068aab1'});
      expect(reissued.status).toBe(201);
      expect(await voucherState()).toMatchObject({Status:'USED',UsedInvID:(await reissued.json()).invID});
      // Credit awards/spends are independent from voucher redemption. Use
      // a new invitee and a fresh immutable approved program version.
      await pool.request().input('tenant',sql.UniqueIdentifier,tenant).query(`
        IF NOT EXISTS(SELECT 1 FROM dbo.TblClient WHERE ClientID=9)
        INSERT dbo.TblClient(ClientID,TenantId,Name,Mobile) VALUES(9,@tenant,N'Credit fixture invitee','01000000009');
      `);
      await changeProgramLifecycle(tenant,7,{programId:saved.programId,expectedRevision:1,programVersion:1,action:'PAUSE'});
      const creditProgram=await saveReferralDraft(tenant,7,{programId:null,expectedVersion:0,name:'Disposable promotional credit',
        rules:{...rules,friendDiscountBps:2500,reward:{kind:'PER_REFERRAL',unit:'CREDIT_MINOR',amount:5000}}});
      await changeProgramLifecycle(tenant,7,{programId:creditProgram.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
      const creditTx=new sql.Transaction(pool);await creditTx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      let creditQuote;
      try{
        const selected=await previewDisposableReferralProgram(creditTx,{tenantId:tenant,clientId:9,branchId:1,code,lines:items});
        if(selected.kind!=='MATCH')throw Error('EXPECTED_CREDIT_MATCH');
        creditQuote=disposableReferralQuote(selected);await creditTx.commit();
      }catch(e){await creditTx.rollback().catch(()=>{});throw e;}
      expect(creditQuote).toMatchObject({unit:'CREDIT_MINOR',awardUnits:5000,grandTotalMinor:15000});
      const source={...body,requestId:'47ae5617-153c-4ca2-b488-adc790f19e89',clientId:9,dynamicReferralQuote:creditQuote,
        grandTotal:150,payCash:150,paymentAllocations:[{paymentMethodId:1,amount:150}]};
      const pilotCreditDenied=await pilotAction(()=>send(source));expect(pilotCreditDenied.status).toBe(409);
      expect((await pilotCreditDenied.json()).code).toBe('ALLOCATION_UNSUPPORTED_SCOPE');
      const earned=await send(source);expect(earned.status).toBe(201);
      const earnedId=(await earned.json()).invID;
      expect((await send(source)).status).toBe(200);
      const creditState=async()=>{
        const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
        try{
          const {readDisposableReferralCredit}=await import('@/lib/referrals/programCreditFixtureLedger');
          const result=await readDisposableReferralCredit(tx,{tenantId:tenant,clientId:7});await tx.commit();return result;
        }catch(e){await tx.rollback().catch(()=>{});throw e;}
      };
      expect(await creditState()).toEqual({earnedMinor:5000,spentMinor:0,availableMinor:5000});
      const useCredit={requestId:'e2b5aa98-8c13-4ba9-9b1b-685289473aba',clientId:7,items,notes:'fixture credit redemption',
        dynamicReferralQuote:{kind:'CREDIT_REDEMPTION',amountMinor:3000},dis:0,disVal:0,grandTotal:170,payCash:170,payVisa:0,
        paymentAllocations:[{paymentMethodId:1,amount:170}]};
      expect((await send({...useCredit,clientId:8})).status).toBe(409);
      expect((await send({...useCredit,dynamicReferralQuote:{kind:'CREDIT_REDEMPTION',amountMinor:5001}})).status).toBe(409);
      auth.stockFails=true;
      try{expect((await send(useCredit)).status).toBe(500);}finally{auth.stockFails=false;}
      expect(await creditState()).toEqual({earnedMinor:5000,spentMinor:0,availableMinor:5000});
      const creditReceipt=await send(useCredit);expect(creditReceipt.status).toBe(201);
      const creditInvoice=(await creditReceipt.json()).invID;
      expect((await send(useCredit)).status).toBe(200);
      expect(await creditState()).toEqual({earnedMinor:5000,spentMinor:3000,availableMinor:2000});
      const refundCredit=(id:number)=>saleDelete(new NextRequest('http://localhost/api/sales/'+id,{
        method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({reason:'fixture credit refund',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:id===creditInvoice?170:150}]})}),
        {params:Promise.resolve({id:String(id)})});
      auth.deleteFails=true;
      try{expect((await refundCredit(creditInvoice)).status).toBe(500);}finally{auth.deleteFails=false;}
      expect(await creditState()).toEqual({earnedMinor:5000,spentMinor:3000,availableMinor:2000});
      expect((await refundCredit(creditInvoice)).status).toBe(200);
      expect(await creditState()).toEqual({earnedMinor:5000,spentMinor:0,availableMinor:5000});
      expect((await refundCredit(creditInvoice)).status).toBe(404);
      // Provisional source-refund preservation policy, only in this CI scope.
      expect((await refundCredit(earnedId)).status).toBe(200);
      expect(await creditState()).toEqual({earnedMinor:5000,spentMinor:0,availableMinor:5000});
      // Earn points through the real POS writer and spend them through the
      // existing member purchase route, never through a duplicate wallet.
      await pool.request().input('tenant',sql.UniqueIdentifier,tenant).query(`
        IF NOT EXISTS(SELECT 1 FROM dbo.TblClient WHERE ClientID=10)
        INSERT dbo.TblClient(ClientID,TenantId,Name,Mobile) VALUES(10,@tenant,N'Coin fixture invitee','01000000010');`);
      await changeProgramLifecycle(tenant,7,{programId:creditProgram.programId,expectedRevision:1,programVersion:1,action:'PAUSE'});
      const coinProgram=await saveReferralDraft(tenant,7,{programId:null,expectedVersion:0,name:'Disposable CUT CLUB coins',
        rules:{...rules,friendDiscountBps:2500,reward:{kind:'PER_REFERRAL',unit:'COINS',amount:250}}});
      await changeProgramLifecycle(tenant,7,{programId:coinProgram.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
      const coinTx=new sql.Transaction(pool);await coinTx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      let coinQuote;
      try{
        const selected=await previewDisposableReferralProgram(coinTx,{tenantId:tenant,clientId:10,branchId:1,code,lines:items});
        if(selected.kind!=='MATCH')throw Error('EXPECTED_COINS_MATCH');
        coinQuote=disposableReferralQuote(selected);await coinTx.commit();
      }catch(e){await coinTx.rollback().catch(()=>{});throw e;}
      expect(coinQuote).toMatchObject({unit:'COINS',awardUnits:250,grandTotalMinor:15000});
      const coinSource={...source,requestId:'7632cad6-a574-4b0e-bcbb-24fba233bcfe',clientId:10,dynamicReferralQuote:coinQuote};
      const coinState=async()=> (await pool.request().query(`
        SELECT (SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=7) Balance,
          (SELECT LifetimeEarnedPoints FROM dbo.TblClientLoyalty WHERE ClientID=7) Lifetime,
          (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger WHERE MovementType=N'REFERRAL_BONUS') Awards,
          (SELECT COUNT(*) FROM dbo.ReferralProgramAllocation WHERE RewardUnit=N'COINS') Allocations,
          (SELECT COUNT(*) FROM dbo.TblinvServHead WHERE ClientID=10) Invoices
      `)).recordset[0];
      const initialCoins={Balance:500,Lifetime:500,Awards:0,Allocations:0,Invoices:0};
      expect(await coinState()).toEqual(initialCoins);
      delete process.env.REFERRAL_DISPOSABLE_DYNAMIC_COINS;
      expect((await send(coinSource)).status).toBe(409);
      process.env.REFERRAL_DISPOSABLE_DYNAMIC_COINS='1';
      await pool.request().query('UPDATE dbo.TblClientLoyalty SET IsActive=0 WHERE ClientID=7');
      try{expect((await send(coinSource)).status).toBe(409);}finally{
        await pool.request().query('UPDATE dbo.TblClientLoyalty SET IsActive=1 WHERE ClientID=7');
      }
      expect(await coinState()).toEqual(initialCoins);
      auth.stockFails=true;
      try{expect((await send(coinSource)).status).toBe(500);}finally{auth.stockFails=false;}
      expect(await coinState()).toEqual(initialCoins);
      const coinReceipt=await send(coinSource);expect(coinReceipt.status).toBe(201);
      const coinInvoice=(await coinReceipt.json()).invID;
      expect((await send(coinSource)).status).toBe(200);
      const awarded={Balance:750,Lifetime:750,Awards:1,Allocations:1,Invoices:1};
      expect(await coinState()).toEqual(awarded);
      const {GET:walletGet}=await import('@/app/api/pos/referrals/wallet/route');
      const {parseUnifiedPosWallet}=await import('@/lib/referrals/posUnifiedWallet');
      const walletResponse=await walletGet(new NextRequest('http://localhost/api/pos/referrals/wallet?mode=unified&clientId=7'));
      expect(walletResponse.status).toBe(200);
      const snapshot= parseUnifiedPosWallet(await walletResponse.json(),7);
      expect(snapshot).toMatchObject({coins:750,promoCreditMinor:5000,creditCheckoutAvailable:true});
      const otherWallet=await walletGet(new NextRequest('http://localhost/api/pos/referrals/wallet?mode=unified&clientId=8'));
      expect(otherWallet.status).toBe(200);
      expect(parseUnifiedPosWallet(await otherWallet.json(),8)).toMatchObject({coins:null,promoCreditMinor:0,vouchers:[]});
      delete process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT;
      try{
        expect((await walletGet(new NextRequest('http://localhost/api/pos/referrals/wallet?mode=unified&clientId=7'))).status).toBe(503);
        process.env.POS_REFERRAL_CHECKOUT_ENABLED='false';process.env.POS_REFERRAL_REDEEM_ENABLED='false';
        const viewRequest=new NextRequest('http://localhost/api/pos/referrals/wallet?mode=unified-read&clientId=7');
        const view=await walletGet(viewRequest);expect(view.status).toBe(200);
        const readOnly=parseUnifiedPosWallet(await view.json(),7,true);
        expect(readOnly).toMatchObject({coins:750,promoCreditMinor:5000,creditCheckoutAvailable:false});
        expect(readOnly.vouchers.every(v=>!v.redemptionEnabled)).toBe(true);
        const previewFlag=process.env.REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED;
        delete process.env.REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED;
        try{expect((await walletGet(viewRequest)).status).toBe(503);}
        finally{if(previewFlag!==undefined)process.env.REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED=previewFlag;}
        expect((await send(coinSource)).status).toBe(503);
        expect(await coinState()).toEqual(awarded);
      }finally{process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT='1';process.env.POS_REFERRAL_CHECKOUT_ENABLED='true';process.env.POS_REFERRAL_REDEEM_ENABLED='true';}

      const ledger=(await pool.request().input('invoice',sql.Int,coinInvoice).query(`
        SELECT ClientID,PointsDelta,PointsBefore,PointsAfter,SourceInvType
        FROM dbo.TblLoyaltyPointLedger WHERE SourceInvID=@invoice AND MovementType=N'REFERRAL_BONUS'
      `)).recordset;
      expect(ledger).toEqual([{ClientID:7,PointsDelta:250,PointsBefore:500,PointsAfter:750,SourceInvType:'مبيعات'}]);
      const memberRequest=(path:string,body:unknown)=>new NextRequest(
        'http://localhost/api/public/cut-club/rewards'+path,{
          method:'POST',headers:{authorization:'Bearer '+process.env.CUT_CLUB_BFF_SHARED_KEY,
            'x-cut-club-session':'A'.repeat(43),'content-type':'application/json'},body:JSON.stringify(body)});
      const intentResponse=await rewardIntentPost(memberRequest('/intent',{action:'prepare',itemId:15,expectedCoins:200}));
      expect(intentResponse.status).toBe(200);
      const intent=(await intentResponse.json()).intent;
      const purchase={itemId:15,expectedCoins:200,idempotencyKey:intent.requestKey};
      const bought=await rewardPurchasePost(memberRequest('/purchase',purchase));expect(bought.status).toBe(200);
      expect(await bought.json()).toMatchObject({ok:true,replayed:false,receipt:{coinsCharged:200,balanceAfter:550}});
      const again=await rewardPurchasePost(memberRequest('/purchase',purchase));expect(again.status).toBe(200);
      expect(await again.json()).toMatchObject({ok:true,replayed:true,receipt:{balanceAfter:550}});
      expect(await coinState()).toEqual({...awarded,Balance:550});
      const {auditDynamicReferralLedger}=await import('../../../scripts/drvo/referral-dynamic-audit');
      const cleanAudit={InvalidDynamicSource:0,InvalidDynamicVoucher:0,InvalidCoinEvidence:0,InvalidCreditSpend:0,UnexpectedCoinPosting:0,OverdrawnCreditOwners:0};
      expect(await auditDynamicReferralLedger(pool)).toEqual(cleanAudit);
      const auditTx=new sql.Transaction(pool);await auditTx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try{
        await new sql.Request(auditTx).input('inv',sql.Int,coinInvoice).query("UPDATE dbo.TblinvServHead SET Dis=50 WHERE invID=@inv");
        expect(await auditDynamicReferralLedger(auditTx)).toEqual({...cleanAudit,InvalidDynamicSource:1});
        await new sql.Request(auditTx).input('inv',sql.Int,coinInvoice).query("UPDATE dbo.TblinvServHead SET Dis=25 WHERE invID=@inv; UPDATE dbo.TblLoyaltyPointLedger SET PointsDelta=1 WHERE SourceInvID=@inv AND MovementType=N'REFERRAL_BONUS'");
        expect(await auditDynamicReferralLedger(auditTx)).toEqual({...cleanAudit,InvalidCoinEvidence:1});
        await new sql.Request(auditTx).input('inv',sql.Int,coinInvoice).query("UPDATE dbo.TblLoyaltyPointLedger SET PointsDelta=250,IdempotencyKey=N'REFERRAL-ALLOC-unmatched-fixture' WHERE SourceInvID=@inv AND MovementType=N'REFERRAL_BONUS'");
        expect(await auditDynamicReferralLedger(auditTx)).toEqual({...cleanAudit,InvalidCoinEvidence:1,UnexpectedCoinPosting:1});
        await new sql.Request(auditTx).input('tenant',sql.UniqueIdentifier,tenant).query("INSERT dbo.ReferralProgramCreditSpend(TenantId,InvoiceID,ClientID,AmountMinor) VALUES(@tenant,2147483000,8,1)");
        expect(await auditDynamicReferralLedger(auditTx)).toEqual({...cleanAudit,InvalidCoinEvidence:1,UnexpectedCoinPosting:1,InvalidCreditSpend:1,OverdrawnCreditOwners:1});
      }finally{await auditTx.rollback();}
      expect(await auditDynamicReferralLedger(pool)).toEqual(cleanAudit);
      expect(await coinState()).toEqual({...awarded,Balance:550});
      // Approved policy: a full source refund takes back the referrer's unspent
      // referral coins (250 of the 550 left), never below zero, exactly once.
      expect((await refundCredit(coinInvoice)).status).toBe(200);
      expect(await coinState()).toEqual({Balance:300,Lifetime:500,Awards:1,Allocations:1,Invoices:0});
      const reversal=(await pool.request().input('invoice',sql.Int,coinInvoice).query(`
        SELECT ClientID,PointsDelta,PointsBefore,PointsAfter,SourceInvID FROM dbo.TblLoyaltyPointLedger
        WHERE MovementType=N'REFERRAL_BONUS_REVERSAL' AND Notes=CONCAT(N'Referral reward taken back, invoice ',@invoice)`)).recordset;
      expect(reversal).toEqual([{ClientID:7,PointsDelta:-250,PointsBefore:550,PointsAfter:300,SourceInvID:null}]);
      // The award stays as history, detached from the deleted invoice.
      expect((await pool.request().query(`SELECT SourceInvID,PointsDelta FROM dbo.TblLoyaltyPointLedger WHERE MovementType=N'REFERRAL_BONUS'`)).recordset)
        .toEqual([{SourceInvID:null,PointsDelta:250}]);
      expect((await refundCredit(coinInvoice)).status).toBe(404);
      expect(await coinState()).toEqual({Balance:300,Lifetime:500,Awards:1,Allocations:1,Invoices:0});
      expect(await auditDynamicReferralLedger(pool)).toEqual(cleanAudit);



    }finally{
      for(const [key,value] of Object.entries(old)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    }
  },30000);
  it('read-only readiness report runs against the actual disposable schema and never exposes voucher codes',async()=>{
    const report=readFileSync('docs/cut-club/sql/staging-readiness-report.sql','utf8');
    const before=await snapshot();
    const result=await pool.request().query(report);
    const sets=result.recordsets as Array<Array<Record<string,unknown>>>;
    expect(sets[0][0]).toMatchObject({DatabaseName:'last132_agent',LoginName:'drvo_agent'});
    expect(sets[1]).toHaveLength(18);
    expect(sets[1].every(row=>row.Status==='PASS')).toBe(true);
    expect(sets[2][0]).toMatchObject({ObjectName:'InsCashMoveSales',Disabled:false,CutClubMarker:1,DecemberMarker:1});
    expect(sets.flat().find(row=>row.ItemID===15&&'MappingStatus' in row)).toMatchObject({ApprovedServiceID:39,CurrentPrice:200,MappingStatus:'PASS'});
    expect(sets.flat().find(row=>row.ItemID===16&&'MappingStatus' in row)).toMatchObject({MappingStatus:'BLOCKED'});
    expect(sets.flat().find(row=>'PaymentReadiness' in row)).toEqual({PaymentReadiness:'PASS'});
    expect(sets.flat().find(row=>'Result' in row)).toEqual({Result:'READ_ONLY_REPORT_COMPLETE'});
    expect(JSON.stringify(sets)).not.toContain(voucher);
    expect(await snapshot()).toEqual(before);
    // The operator wrapper consumes the same result, distinguishes report
    // completion from release admission and never prints raw driver errors.
    const {summarizeReadiness}=await import('../../../scripts/cut-club/staging-readiness.cjs');
    const summary=summarizeReadiness(sets);
    expect(summary.status).toBe('BLOCKED');
    expect(summary.blockers).toContain('REWARD_MAPPING_16');
    expect(summary.blockers).toContain('LOYALTY_PROCEDURE_HASH');
    // Wrong database on the same disposable host, with the same login.
    // No connection to the live database or credential is used.
    const master=await new sql.ConnectionPool({
      server:'127.0.0.1',port:1433,database:'master',user:'drvo_agent',
      password:process.env.CUT_CLUB_CLAIM_EPHEMERAL_AGENT_PASSWORD!,
      options:{encrypt:false,trustServerCertificate:true},pool:{max:1,min:0},
    }).connect();
    try{await expect(master.request().query(report)).rejects.toThrow('CUT_CLUB_STAGING_ONLY');}
    finally{await master.close();}
  });
  it('readiness summary rejects duplicate or unknown required objects and invalid active branch IDs',async()=>{
    const {summarizeReadiness}=await import('../../../scripts/cut-club/staging-readiness.cjs');
    const objects=["Tenant","Location","TblPaymentMethods","TblSettingValues","TblClient","TblClientInventory","TblLoyaltyStoreItem","TblPro","TblinvServHead","TblinvServDetail","TblinvServPayment","TblCashMove","TblInventoryUsageLog","CutClubVoucherInvoiceClaim","TblPosSaleRequest","TreasuryMovementRegistry","TblLoyaltyPointLedger","TblSensitiveActionAuditLog"];
    const report=()=>[
      {DatabaseName:'last132_agent',LoginName:'drvo_agent',CompatibilityLevel:150},
      ...objects.map(RequiredObject=>({RequiredObject,Status:'PASS'})),
      {ObjectName:'InsCashMoveSales',DefinitionHash:'a'.repeat(64),Disabled:false,CutClubMarker:1,DecemberMarker:1},
      {ObjectName:'sp_Loyalty_EarnPointsFromSale',DefinitionHash:'b'.repeat(64)},
      {LegacyBranchId:1,Status:'active'},{PaymentReadiness:'PASS'},
      ...[[15,39],[16,22],[17,11],[18,9]].map(([ItemID,ApprovedServiceID])=>({ItemID,ApprovedServiceID,MappingStatus:'PASS'})),
      {Result:'READ_ONLY_REPORT_COMPLETE'},
    ];
    expect(summarizeReadiness([report()]).status).toBe('METADATA_READY_FOR_REVIEW');
    for(const RequiredObject of [objects[1],'UnknownTable']){
      const rows=report();rows[1]={RequiredObject,Status:'PASS'};
      expect(summarizeReadiness([rows]).blockers).toContain('SCHEMA_REPORT_INCOMPLETE');
    }
    for(const LegacyBranchId of [null,0,-1,2,'1',1.5]){
      const rows:Record<string,unknown>[]=report();
      const branch=rows.find(row=>'LegacyBranchId' in row)!;
      branch.LegacyBranchId=LegacyBranchId;
      expect(summarizeReadiness([rows]).blockers).toContain('ACTIVE_BRANCH');
    }
  });
  it('requires the configured CUT CLUB payment method, staging branch, trigger and tenant',async()=>{
    expect(await requireCutClubZeroPayment(pool,tenant,1)).toBe(701);
    const originalHash=process.env.CUT_CLUB_STAGING_ZERO_TRIGGER_SHA256;
    try{
      delete process.env.CUT_CLUB_STAGING_ZERO_TRIGGER_SHA256;
      await expect(requireCutClubZeroPayment(pool,tenant,1)).rejects.toThrow();
      process.env.CUT_CLUB_STAGING_ZERO_TRIGGER_SHA256='0'.repeat(64);
      await expect(requireCutClubZeroPayment(pool,tenant,1)).rejects.toThrow();
    }finally{process.env.CUT_CLUB_STAGING_ZERO_TRIGGER_SHA256=originalHash;}
    await expect(requireCutClubZeroPayment(pool,tenant,2)).rejects.toThrow();
    const approved=process.env.CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON!;
    process.env.CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON=JSON.stringify([tenant+':1',tenant+':2',tenant+':3']);
    try{
      await expect(requireCutClubZeroPayment(pool,tenant,2)).rejects.toThrow();
      await expect(requireCutClubZeroPayment(pool,tenant,3)).rejects.toThrow();
    }finally{process.env.CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON=approved;}
    const invalid=new sql.Transaction(pool);await invalid.begin();
    try{
      await new sql.Request(invalid).query("UPDATE dbo.TblSettingValues SET Value=701 WHERE Name=N'SplitClearingMethodID'");
      await expect(requireCutClubZeroPayment(invalid,tenant,1)).rejects.toThrow();
    }finally{await invalid.rollback();}
    await expect(requireCutClubZeroPayment(pool,'00000000-0000-4000-8000-000000000001',1)).rejects.toThrow();
    for(const id of ['702','703','999','0','701.0']){
      process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_METHOD_ID=id;
      try{await expect(requireCutClubZeroPayment(pool,tenant,1)).rejects.toThrow();}
      finally{process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_METHOD_ID='701';}
    }
    process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_ENABLED='false';
    try{await expect(requireCutClubZeroPayment(pool,tenant,1)).rejects.toThrow();}
    finally{process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_ENABLED='true';}
    expect(()=>denyCutClubReservedPayment(701,[])).toThrow('CUT_CLUB_RESERVED_PAYMENT_METHOD');
    expect(()=>denyCutClubReservedPayment(1,[{paymentMethodId:701}])).toThrow('CUT_CLUB_RESERVED_PAYMENT_METHOD');
    expect(()=>denyCutClubReservedPayment(702,[])).not.toThrow();
    const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      await new sql.Request(tx).query('DISABLE TRIGGER dbo.InsCashMoveSales ON dbo.TblinvServHead');
      await expect(requireCutClubZeroPayment(tx,tenant,1)).rejects.toThrow('CUT_CLUB_ZERO_PAYMENT_NOT_READY');
    }finally{await tx.rollback();}
  });
  it('denies persisted reserved method even when configuration is removed',async()=>{
    const saved=process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_METHOD_ID;
    const tx=new sql.Transaction(pool);await tx.begin();
    try{
      delete process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_METHOD_ID;
      await expect(assertNoCutClubInternalPayment(tx,701,[])).rejects.toThrow('CUT_CLUB_RESERVED_PAYMENT_METHOD');
      await expect(assertNoCutClubInternalPayment(tx,702,[{paymentMethodId:701}])).rejects.toThrow('CUT_CLUB_RESERVED_PAYMENT_METHOD');
      await expect(assertNoCutClubInternalPayment(tx,702,[])).resolves.toBeUndefined();
    }finally{process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_METHOD_ID=saved;await tx.rollback();}
  });
  it('reviewed trigger patch preserves paid and December flows and excludes only scoped CUT CLUB zero sales',async()=>{
    const tx=new sql.Transaction(pool);await tx.begin();
    try{
      await new sql.Request(tx).query(`
        INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,PaymentMethodID,GrandTotal,Payment)
        VALUES (710,N'مبيعات',7,1,701,0,0),(711,N'مبيعات',7,1,702,0,0),
          (712,N'مبيعات',7,1,702,200,200),(713,N'مبيعات',7,2,701,0,0),
          (714,N'مبيعات',7,1,701,200,200),(715,N'مبيعات',7,1,703,0,0);
      `);
      const r=await new sql.Request(tx).query('SELECT invID FROM dbo.TblCashMove ORDER BY invID');
      expect(r.recordset.map(x=>x.invID)).toEqual([712,713,714,715]);
      await assertVoucherInvoiceHasNoCollection(tx,710);
      await expect(assertVoucherInvoiceHasNoCollection(tx,713)).rejects.toThrow();
    }finally{await tx.rollback();}
  });
  it('real POS preview HTTP handler checks permission and ownership; no inventory consumed',async()=>{
    const req=(clientId:number)=>new NextRequest('http://localhost/api/pos/cut-club/staging-mode',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({clientId,code:voucher})
    });
    expect(await (await statusGet()).json()).toEqual({enabled:true});
    const ok=await previewPost(req(7));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toContain('no-store');
    expect(await ok.json()).toEqual({serviceId:39,originalPrice:200});
    expect((await previewPost(req(8))).status).toBe(409);
    auth.allow=false;
    try{expect((await previewPost(req(7))).status).toBe(403);}
    finally{auth.allow=true;}
    expect(await snapshot()).toMatchObject({Voucher:'ACTIVE',Claims:0,Logs:0,Invoices:0});
  });
  // HTTP handler + both real transaction owners + real allocator and SQL
  // ledger/claim/trigger. Staff cookie and tenant/user authorization are real; operational gates, inventory, payroll
  // and post-commit external effects are isolated at their boundaries.
  it.each([true,false])('actual sales POST saves and replays a voucher (extracted=%s)',async(extracted)=>{
    auth.extracted=extracted;
    const requestId='2917af31-cdd3-497b-b5aa-b8d07b1a2b23';
    const body={requestId,clientId:7,items:[{proId:39,empId:7,sPrice:200,qty:1,dis:100,disVal:200,bonus:0,notes:'fixture'}],
      cutClubVoucherCode:voucher,grandTotal:0,dis:0,disVal:0,payCash:0,payVisa:0,paymentAllocations:[],notes:'fixture'};
    const send=(p:Record<string,unknown>)=>salePost(new NextRequest('http://localhost/api/sales',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)
    }));
    expect((await send({...body,payCash:1})).status).toBe(400);
    auth.allow=false;
    try{expect((await send(body)).status).toBe(403);}finally{auth.allow=true;}
    auth.stockFails=true;
    try{expect((await send(body)).status).toBe(500);}finally{auth.stockFails=false;}
    expect(await snapshot()).toMatchObject({Voucher:'ACTIVE',Claims:0,Invoices:0});
    const pending=await pool.request().query('SELECT COUNT(*) AS C FROM dbo.TblPosSaleRequest');
    expect(pending.recordset[0].C).toBe(0);
    const responses=await Promise.all([send(body),send(body)]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,201]);
    const results=await Promise.all(responses.map(r=>r.json()));
    expect(results[0].invID).toBe(results[1].invID);
    const id=results[0].invID;
    expect(id).toBeGreaterThan(0);
    expect(await snapshot()).toMatchObject({Voucher:'USED',UsedInvID:id,Claims:1,Applied:1,Logs:1,Invoices:1});
    auth.shiftOpen=false;
    const replay=await send(body);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({invID:id,replayed:true});
    expect((await send({...body,clientId:8})).status).toBe(409);
    auth.shiftOpen=true;
    expect((await send({...body,requestId:'a1f89b65-60e2-4c67-8c51-ae5a912921dd'})).status).not.toBe(201);
    const counts=await pool.request().query(`SELECT
      (SELECT COUNT(*) FROM dbo.TblCashMove) Cash,
      (SELECT COUNT(*) FROM dbo.TblinvServPayment) Payments,
      (SELECT COUNT(*) FROM dbo.TblPosSaleRequest WHERE Status=N'COMMITTED') Requests`);
    expect(counts.recordset[0]).toEqual({Cash:0,Payments:0,Requests:1});
    expect(treasuryPoster).not.toHaveBeenCalled();
    expect(postCommit).toHaveBeenCalledTimes(1);
    expect(postCommit).toHaveBeenCalledWith(expect.objectContaining({cutClubVoucherRedeemed:true,grandTotal:0}));
    const mutation=(method:string,payload:Record<string,unknown>,invoiceId=id)=>new NextRequest('http://localhost/api/sales/'+invoiceId,{
      method,headers:{'content-type':'application/json'},body:JSON.stringify(payload)
    });
    const params=(invoiceId=id)=>({params:Promise.resolve({id:String(invoiceId)})});
    const cancel=(reason='fixture cancel',invoiceId=id)=>saleDelete(mutation('DELETE',{reason},invoiceId),params(invoiceId));
    expect((await cancel('')).status).toBe(400);
    auth.mutationAllowed=false;
    try{expect((await cancel()).status).toBe(403);}finally{auth.mutationAllowed=true;}
    const edit=await salePut(mutation('PUT',{clientId:7,items:body.items,reason:'fixture edit'}),params());
    expect(edit.status).not.toBe(200);
    expect(await edit.json()).toMatchObject({error:'CUT_CLUB_CLAIMED_INVOICE_REQUIRES_CANCEL_REISSUE'});
    auth.deleteFails=true;
    try{expect((await cancel()).status).toBe(500);}finally{auth.deleteFails=false;}
    expect(await snapshot()).toMatchObject({Voucher:'USED',UsedInvID:id,Claims:1,Applied:1,Invoices:1});
    // Orphaned registry or earned points must stop cancellation, not be erased.
    for(const corrupt of [
      {insert:"INSERT dbo.TreasuryMovementRegistry(TenantId,IdempotencyKey,SourceRef) VALUES('"+tenant+"',N'pos-sale:مبيعات:"+id+"',N'pos-sale:"+id+"')",cleanup:"DELETE dbo.TreasuryMovementRegistry"},
      {insert:"INSERT dbo.TblLoyaltyPointLedger(SourceInvID) VALUES("+id+")",cleanup:"DELETE dbo.TblLoyaltyPointLedger"},
    ]){
      await pool.request().query(corrupt.insert);
      try{
        expect((await send(body)).status).toBe(409);
        expect((await cancel()).status).not.toBe(200);
        expect(await snapshot()).toMatchObject({Voucher:'USED',Claims:1,Applied:1,Invoices:1});
      }finally{await pool.request().query(corrupt.cleanup);}
    }
    const cancelled=await cancel();
    expect(cancelled.status).toBe(200);
    const result=await cancelled.json();
    expect(result.auditId).toBeGreaterThan(0);
    const audit=await pool.request().input('audit',sql.Int,result.auditId).query("SELECT ExecutionStatus,OldData,Reason FROM dbo.TblSensitiveActionAuditLog WHERE AuditID=@audit");
    expect(audit.recordset[0]).toMatchObject({ExecutionStatus:'success',Reason:'fixture cancel'});
    const old=JSON.parse(audit.recordset[0].OldData);
    expect(old.cutClubClaim).toMatchObject({inventoryId:31,clientId:7,serviceId:39,status:'APPLIED'});
    expect(audit.recordset[0].OldData).not.toContain(voucher);
    expect((await cancel()).status).toBe(404);
    expect((await send(body)).status).toBe(409);
    expect(await snapshot()).toMatchObject({Voucher:'ACTIVE',Claims:1,Applied:0,Invoices:0});
    // A deliberate reissue uses a NEW UUID and the allocator must not recycle
    // the cancelled invoice ID, whose committed request remains in history.
    const reissue={...body,requestId:'a1f89b65-60e2-4c67-8c51-ae5a912921dd'};
    const fresh=await send(reissue);expect(fresh.status).toBe(201);
    const newId=(await fresh.json()).invID;expect(newId).toBeGreaterThan(id);
    expect((await send(body)).status).toBe(409);
    expect(await snapshot()).toMatchObject({Voucher:'USED',UsedInvID:newId,Claims:2,Applied:1,Logs:2,Invoices:1});
    expect((await cancel('fixture reissue cancel',newId)).status).toBe(200);
    expect(await snapshot()).toMatchObject({Voucher:'ACTIVE',Claims:2,Applied:0,Invoices:0});
    const final=await pool.request().query(`SELECT (SELECT COUNT(*) FROM dbo.TblCashMove) Cash,
      (SELECT COUNT(*) FROM dbo.TblinvServPayment) Payments,
      (SELECT COUNT(*) FROM dbo.TblPosSaleRequest WHERE Status=N'COMMITTED') Requests,
      (SELECT COUNT(*) FROM dbo.TblSensitiveActionAuditLog WHERE ActionType=N'delete_invoice' AND ExecutionStatus=N'success') Cancels`);
    expect(final.recordset[0]).toEqual({Cash:0,Payments:0,Requests:2,Cancels:2});
    const ledgers=await pool.request().query("SELECT (SELECT COUNT(*) FROM dbo.TreasuryMovementRegistry) AS Treasury,(SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger) AS Loyalty");
    expect(ledgers.recordset[0]).toEqual({Treasury:0,Loyalty:0});
    expect(treasuryRemover).not.toHaveBeenCalled(); // zero-paid cancels must not manufacture a Treasury movement
  });
  // Real member authentication + purchase routes and both POS transaction
  // owners use the SAME disposable pool. Staff cookie/user/membership are real;
  // role, commercial, shift and external effects remain fixture boundaries.
  it.each([true,false])('purchased voucher traverses real member and POS handlers with one ledger (extracted=%s)',async(extracted)=>{
    auth.extracted=extracted;
    const memberRequest=(path:string,body?:unknown,extra:Record<string,string>={})=>new NextRequest(
      'http://localhost/api/public/cut-club/rewards'+path,{
        method:body===undefined?'GET':'POST',
        headers:{authorization:'Bearer '+process.env.CUT_CLUB_BFF_SHARED_KEY,'x-cut-club-session':'A'.repeat(43),'content-type':'application/json',...extra},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),
      });
    const json=async(res:Response,status:number)=>{
      expect(res.status).toBe(status);
      return res.json();
    };
    const prepared=await json(await rewardIntentPost(memberRequest('/intent',{action:'prepare',itemId:15,expectedCoins:200})),200);
    expect(prepared.intent.status).toBe('PENDING');
    const purchaseBody={itemId:15,expectedCoins:200,idempotencyKey:prepared.intent.requestKey};
    const purchase=await json(await rewardPurchasePost(memberRequest('/purchase',purchaseBody)),200);
    expect(purchase).toMatchObject({ok:true,replayed:false,receipt:{itemId:15,coinsCharged:200,balanceAfter:300}});
    const retry=await json(await rewardPurchasePost(memberRequest('/purchase',purchaseBody)),200);
    expect(retry).toEqual({...purchase,replayed:true});
    const {inventoryId,voucherCode}=purchase.receipt;
    expect(inventoryId).toBeGreaterThan(31);
    const header={'x-cut-club-inventory-id':String(inventoryId)};
    const reveal=async(status:number)=>json(await rewardVoucherGet(memberRequest('/voucher',undefined,header)),status);
    expect(await reveal(200)).toEqual({ok:true,voucher:{inventoryId,voucherCode}});
    await json(await rewardIntentPost(memberRequest('/intent',{action:'acknowledge',requestKey:purchaseBody.idempotencyKey})),200);
    const financial=async()=> (await pool.request().input('inventory',sql.Int,inventoryId).query(`
      SELECT (SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=7) Coins,
        (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=15) Stock,
        (SELECT COUNT(*) FROM dbo.CutClubRewardCommand) Commands,
        (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger) LedgerRows,
        (SELECT SUM(PointsDelta) FROM dbo.TblLoyaltyPointLedger) Delta,
        (SELECT Status FROM dbo.TblClientInventory WHERE InventoryID=@inventory) Voucher,
        (SELECT COUNT(*) FROM dbo.TblinvServHead) Invoices,
        (SELECT COUNT(*) FROM dbo.TblCashMove) Cash,
        (SELECT COUNT(*) FROM dbo.TblinvServPayment) Payments,
        (SELECT COUNT(*) FROM dbo.CutClubVoucherInvoiceClaim WHERE InventoryID=@inventory AND Status=N'APPLIED') Applied,
        (SELECT COUNT(*) FROM dbo.CutClubVoucherInvoiceClaim WHERE InventoryID=@inventory AND Status=N'REVERSED') Reversed
    `)).recordset[0];
    const purchased={Coins:300,Stock:0,Commands:1,LedgerRows:1,Delta:-200,Cash:0,Payments:0};
    expect(await financial()).toEqual({...purchased,Voucher:'ACTIVE',Invoices:0,Applied:0,Reversed:0});
    const body={requestId:'2917af31-cdd3-497b-b5aa-b8d07b1a2b23',clientId:7,
      items:[{proId:39,empId:7,sPrice:200,qty:1,dis:100,disVal:200,bonus:0,notes:'fixture'}],
      cutClubVoucherCode:voucherCode,grandTotal:0,dis:0,disVal:0,payCash:0,payVisa:0,paymentAllocations:[],notes:'fixture'};
    const send=(p:Record<string,unknown>)=>salePost(new NextRequest('http://localhost/api/sales',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)}));
    // A valid member voucher is not a POS credential. Invalid/expired staff
    // cookies, deleted user, missing membership and foreign branch must not
    // create an invoice or consume a purchased voucher.
    const activeToken=fixtureStaffToken();
    for(const invalid of [null,activeToken.slice(0,-1)+(activeToken.endsWith('A')?'B':'A'),
      fixtureStaffToken({iat:Math.floor(Date.now()/1000)-86401}),
      fixtureStaffToken({ActiveBranchID:999})]){
      staffCookie.value=invalid;
      expect((await send(body)).status).toBe(401);
      expect(await financial()).toEqual({...purchased,Voucher:'ACTIVE',Invoices:0,Applied:0,Reversed:0});
    }
    for(const denied of [
      {change:'UPDATE dbo.TblUser SET isDeleted=1 WHERE UserID=7',restore:'UPDATE dbo.TblUser SET isDeleted=0 WHERE UserID=7'},
      {change:'UPDATE dbo.TenantMembership SET LegacyUserId=999 WHERE LegacyUserId=7',restore:'UPDATE dbo.TenantMembership SET LegacyUserId=7 WHERE LegacyUserId=999'},
    ]){
      try{
        staffCookie.value=fixtureStaffToken();
        await pool.request().query(denied.change);
        expect((await send(body)).status).toBe(401);
        expect(await financial()).toEqual({...purchased,Voucher:'ACTIVE',Invoices:0,Applied:0,Reversed:0});
      }finally{await pool.request().query(denied.restore);}
    }
    staffCookie.value=fixtureStaffToken();
    const sale=await json(await send(body),201);
    expect(await json(await send(body),200)).toMatchObject({invID:sale.invID,replayed:true});
    expect(await financial()).toEqual({...purchased,Voucher:'USED',Invoices:1,Applied:1,Reversed:0});
    await reveal(404);
    const cancel=()=>saleDelete(new NextRequest('http://localhost/api/sales/'+sale.invID,{
      method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({reason:'fixture cancel purchased reward'})}),
      {params:Promise.resolve({id:String(sale.invID)})});
    auth.deleteFails=true;
    try{expect((await cancel()).status).toBe(500);}finally{auth.deleteFails=false;}
    expect(await financial()).toEqual({...purchased,Voucher:'USED',Invoices:1,Applied:1,Reversed:0});
    expect((await cancel()).status).toBe(200);
    expect(await reveal(200)).toEqual({ok:true,voucher:{inventoryId,voucherCode}});
    expect((await send(body)).status).toBe(409);
    expect(await financial()).toEqual({...purchased,Voucher:'ACTIVE',Invoices:0,Applied:0,Reversed:1});
    const again=await json(await send({...body,requestId:'a1f89b65-60e2-4c67-8c51-ae5a912921dd'}),201);
    expect(again.invID).toBeGreaterThan(sale.invID);
    expect(await financial()).toEqual({...purchased,Voucher:'USED',Invoices:1,Applied:1,Reversed:1});
    expect(treasuryPoster).not.toHaveBeenCalled();
  });
  it('committed zero invoice replays same request, never consumes twice, rejects tampering and cancellation',async()=>{
    const body={clientId:7,items:[{proId:39,sPrice:200,qty:1,dis:100,disVal:200}],
      cutClubVoucherCode:voucher,grandTotal:0,paymentAllocations:[]};
    const requestId='2ca6be48-092e-4d1e-9e31-98464bd4f991';
    const make=(payload:Record<string,unknown>)=>createSaleIdempotencyIntent({tenantId:tenant,userId:7,branchId:1,rawRequestId:requestId,payload})!;
    const intent=make(body);
    const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      const reservation=await reserveSaleRequest(tx,intent);
      expect(reservation?.kind).toBe('new');
      const method=await requireCutClubZeroPayment(tx,tenant,1);
      await new sql.Request(tx).input('method',sql.Int,method).query(`
        INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,PaymentMethodID)
          VALUES(720,N'مبيعات',7,1,@method);
        INSERT dbo.TblinvServDetail(invID,invType,ProID,SPrice,SPriceAfterDis,Qty)
          VALUES(720,N'مبيعات',39,200,0,1);
      `);
      await assertVoucherInvoiceHasNoCollection(tx,720);
      expect(await stageVoucherOnNewSale(tx,{trustedTenantId:tenant,trustedBranchId:1,trustedClientId:7,invoiceId:720,voucherCode:voucher})).toBe(true);
      await completeSaleRequest(tx,reservation,{invID:720,invType:'مبيعات'});
      await tx.commit();
    }catch(e){await tx.rollback().catch(()=>null);throw e;}
    const prior=await snapshot();
    expect(await lookupCommittedSaleReplay(pool,intent)).toEqual({invID:720,invType:'مبيعات',replayed:true});
    await expect(lookupCommittedSaleReplay(pool,make({...body,clientId:8}))).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
    expect(await snapshot()).toEqual(prior);
    const cancel=new sql.Transaction(pool);await cancel.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      expect(await reverseStagingClaimBeforeSaleDeletion(cancel,{trustedTenantId:tenant,trustedBranchId:1,invoiceId:720})).toBe(true);
      await new sql.Request(cancel).query('DELETE FROM dbo.TblinvServDetail WHERE invID=720; DELETE FROM dbo.TblinvServHead WHERE invID=720;');
      await cancel.commit();
    }catch(e){await cancel.rollback().catch(()=>null);throw e;}
    await expect(lookupCommittedSaleReplay(pool,intent)).rejects.toMatchObject({code:'IDEMPOTENCY_INCONSISTENT'});
    expect(await snapshot()).toMatchObject({Voucher:'ACTIVE',Claims:1,Applied:0,Invoices:0});
  });
  it('read-only preview returns exact service and current price without consuming voucher',async()=>{
    const input={trustedTenantId:tenant,trustedBranchId:1,trustedClientId:7,voucherCode:voucher};
    expect(await previewStagingVoucher(pool,input)).toEqual({serviceId:39,originalPrice:200});
    await expect(previewStagingVoucher(pool,{...input,trustedClientId:8})).rejects.toThrow();
    await expect(previewStagingVoucher(pool,{...input,trustedBranchId:2})).rejects.toThrow();
    expect(await snapshot()).toMatchObject({Voucher:'ACTIVE',Claims:0,Logs:0,Invoices:0});
  });
  it('zero collection on the test trigger leaves no cash or payment rows; unexpected rows fail closed',async()=>{
    const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      const method=await requireCutClubZeroPayment(tx,tenant,1);
      await new sql.Request(tx).input('method',sql.Int,method).query(`
        INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,PaymentMethodID)
          VALUES(700,N'مبيعات',7,1,@method);
        INSERT dbo.TblinvServDetail(invID,invType,ProID,SPrice,SPriceAfterDis,Qty)
          VALUES(700,N'مبيعات',39,200,0,1);
      `);
      await assertVoucherInvoiceHasNoCollection(tx,700);
      await new sql.Request(tx).query("INSERT dbo.TblCashMove(invID,invType) VALUES(700,N'مبيعات')");
      await expect(assertVoucherInvoiceHasNoCollection(tx,700)).rejects.toThrow('CUT_CLUB_VOUCHER_UNEXPECTED_COLLECTION');
    }finally{await tx.rollback();}
    expect(await snapshot()).toMatchObject({Voucher:'ACTIVE',Claims:0,Invoices:0});
    const counts=await pool.request().query('SELECT (SELECT COUNT(*) FROM dbo.TblCashMove) AS Cash,(SELECT COUNT(*) FROM dbo.TblinvServPayment) AS Payments');
    expect(counts.recordset[0]).toEqual({Cash:0,Payments:0});
  });
  it('claim, invoice, voucher USED, and immutable usage log commit together',async()=>{
    expect(await attempt({invId:500})).toBe(true);
    expect(await snapshot()).toEqual({
      Voucher:'USED',UsedInvID:500,Claims:1,Applied:1,Logs:1,Invoices:1,
    });
  });
  it('same voucher on competing invoices can be claimed only once',async()=>{
    const results=await Promise.allSettled([
      attempt({invId:501}),attempt({invId:502}),
    ]);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    expect(results.filter(x=>x.status==='rejected')).toHaveLength(1);
    expect(await snapshot()).toMatchObject({
      Voucher:'USED',Claims:1,Applied:1,Logs:1,Invoices:1,
    });
  });
  it('rejected owner, wrong service and non-zero benefit rollback the invoice',async()=>{
    await expect(attempt({invId:503,clientId:8})).rejects.toThrow();
    await expect(attempt({invId:504,serviceId:22})).rejects.toThrow();
    await expect(attempt({invId:505,benefit:100})).rejects.toThrow();
    expect(await snapshot()).toEqual({
      Voucher:'ACTIVE',UsedInvID:null,Claims:0,Applied:0,Logs:0,Invoices:0,
    });
  });
  it('rejects every extra sale line even when it is paid, free, foreign, deleted or missing from the catalog',async()=>{
    const cases=[
      {serviceId:22,price:100},
      {serviceId:22,price:0},
      {serviceId:39,price:0},
      {serviceId:9901,price:100},
      {serviceId:9902,price:0},
      {serviceId:9903,price:0},
    ];
    for(const [index,extraLine] of cases.entries()){
      await expect(attempt({invId:600+index,extraLine}))
        .rejects.toThrow('CUT_CLUB_CLAIM_INVOICE_BENEFIT_MISMATCH');
      expect(await snapshot()).toEqual({
        Voucher:'ACTIVE',UsedInvID:null,Claims:0,Applied:0,Logs:0,Invoices:0,
      });
      const remaining=await pool.request().query('SELECT COUNT(*) AS C FROM dbo.TblinvServDetail');
      expect(remaining.recordset[0]?.C).toBe(0);
    }
    // A reused numeric ID from a distinct invoice namespace is not a sale line.
    expect(await attempt({invId:610,extraLine:{serviceId:22,price:100,invType:'مصروفات'}})).toBe(true);
    expect(await snapshot()).toMatchObject({Voucher:'USED',Claims:1,Applied:1,Logs:1,Invoices:1});
  });
  it.each(['pro',null])('rejects voucher preview and sale when mapped service type becomes %s',async(proType)=>{
    const initial=await snapshot();
    const setType=async(value:string|null)=>pool.request().input('type',sql.NVarChar(50),value)
      .query('UPDATE dbo.TblPro SET ProType=@type WHERE ProID=39');
    try{
      await setType(proType);
      await expect(previewStagingVoucher(pool,{trustedTenantId:tenant,trustedBranchId:1,trustedClientId:7,voucherCode:voucher})).rejects.toThrow('CUT_CLUB_CLAIM_SERVICE_NOT_APPROVED');
      await expect(attempt({invId:799})).rejects.toThrow('CUT_CLUB_CLAIM_SERVICE_NOT_APPROVED');
      expect(await snapshot()).toEqual(initial);
    }finally{await setType('serv');}
  });
  it('rejects a changed original service price before consuming a voucher',async()=>{
    await expect(attempt({invId:520,originalPrice:199.99})).rejects.toThrow('CUT_CLUB_CLAIM_CATALOG_PRICE_MISMATCH');
    await expect(attempt({invId:521,originalPrice:201})).rejects.toThrow('CUT_CLUB_CLAIM_CATALOG_PRICE_MISMATCH');
    expect(await snapshot()).toEqual({
      Voucher:'ACTIVE',UsedInvID:null,Claims:0,Applied:0,Logs:0,Invoices:0,
    });
    expect(await attempt({invId:522,originalPrice:200})).toBe(true);
  });
  it('a later sale failure rolls back even a successful staged voucher claim',async()=>{
    await expect(attempt({invId:506,throwAfter:true})).rejects.toThrow();
    expect(await snapshot()).toEqual({
      Voucher:'ACTIVE',UsedInvID:null,Claims:0,Applied:0,Logs:0,Invoices:0,
    });
  });
  it('in-place edit is blocked; cancellation restores voucher with claim REVERSED',async()=>{
    await attempt({invId:507});
    const tx=new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      await expect(denyEditOfStagingClaimedSale(tx,507))
        .rejects.toThrow('CUT_CLUB_CLAIMED_INVOICE_REQUIRES_CANCEL_REISSUE');
      expect(await reverseStagingClaimBeforeSaleDeletion(tx,{
        trustedTenantId:tenant,trustedBranchId:1,invoiceId:507,
      })).toBe(true);
      await new sql.Request(tx).input('id',sql.Int,507).query(`
        DELETE FROM dbo.TblinvServDetail WHERE invID=@id;
        DELETE FROM dbo.TblinvServHead WHERE invID=@id;
      `);
      await tx.commit();
    }catch(e){await tx.rollback().catch(()=>{});throw e;}
    expect(await snapshot()).toEqual({
      Voucher:'ACTIVE',UsedInvID:null,Claims:1,Applied:0,Logs:1,Invoices:0,
    });
  });
  it('cancellation refuses unexpected cash, payments, changed financial totals or owner and preserves claim',async()=>{
    await attempt({invId:509});
    const before=await snapshot();
    for(const mutation of [
      "INSERT dbo.TblCashMove(invID,invType) VALUES(509,N'مبيعات')",
      "INSERT dbo.TblCashMove(invID,invType) VALUES(509,N'مصروفات')",
      "INSERT dbo.TblinvServPayment(invID,invType) VALUES(509,N'مبيعات')",
      "UPDATE dbo.TblinvServHead SET GrandTotal=1 WHERE invID=509",
      "UPDATE dbo.TblinvServHead SET ClientID=8 WHERE invID=509",
    ]){
      const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try{
        await new sql.Request(tx).query(mutation);
        await expect(reverseStagingClaimBeforeSaleDeletion(tx,{
          trustedTenantId:tenant,trustedBranchId:1,invoiceId:509,
        })).rejects.toThrow();
        const r=await new sql.Request(tx).query("SELECT Status FROM dbo.TblClientInventory WHERE InventoryID=31");
        expect(r.recordset[0]?.Status).toBe('USED');
      }finally{await tx.rollback();}
      expect(await snapshot()).toEqual(before);
    }
  });
  it('invoice deletion failure restores claim and USED state by rollback',async()=>{
    await attempt({invId:508});
    const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      expect(await reverseStagingClaimBeforeSaleDeletion(tx,{
        trustedTenantId:tenant,trustedBranchId:1,invoiceId:508,
      })).toBe(true);
      throw Error('SIMULATED_INVOICE_DELETE_FAILURE');
    }catch{await tx.rollback();}
    expect(await snapshot()).toEqual({
      Voucher:'USED',UsedInvID:508,Claims:1,Applied:1,Logs:1,Invoices:1,
    });
  });
  it('positive product checkout, exact seller, atomic target and refund through both actual signed POS routes',async()=>{
    // This is the existing disposable signed-cookie fixture, never a live DB.
    // Actual immutable release policy requires isolated DB/login/marker and exact signed scope.
    // Use a separate disposable migration connection. DDL scripts set
    // NOCOUNT ON, and pooled checkout connections must retain normal
    // rowsAffected semantics for request reservation.
    const migrationPool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',
      user:'drvo_agent',password:process.env.CUT_CLUB_CLAIM_EPHEMERAL_AGENT_PASSWORD!,
      options:{encrypt:false,trustServerCertificate:true}}).connect();
    const migrate=async(path:string)=>{
      for(const batch of readFileSync(path,'utf8').split(/^GO\s*$/im).filter(b=>b.trim()))await migrationPool.request().batch(batch);
    };
    await pool.request().batch(`
      CREATE UNIQUE INDEX UX_Fixture_ProductCash_ID ON dbo.TblCashMove(ID);
      ALTER TABLE dbo.TblBranch ADD IsActive bit NOT NULL DEFAULT(1);
      ALTER TABLE dbo.TblEmp ADD isActive bit NOT NULL DEFAULT(1);
      CREATE TABLE dbo.TblEmpBranchAssignment(EmpID int,BranchID int,IsActive bit,EffectiveFrom date,EffectiveTo date null);
      INSERT dbo.TblEmp(EmpID,EmpName,TenantId) VALUES(8,N'Explicit product seller','${tenant}');
      INSERT dbo.TblEmpBranchAssignment VALUES(8,1,1,'20260101',NULL);
      INSERT dbo.TblPro(ProID,TenantId,isDeleted,SPrice1,PPrice,ProType,ProName) VALUES(45,'${tenant}',0,500,250,N'pro',N'Fixture retail product');
    `);
    try{
    await migrate('docs/product-target-draft/apply-product-target-earning.sql');
    await migrate('db/migrations/create-tbl-emp-ledger-entry.sql');
    await pool.request().query('ALTER TABLE dbo.TblEmpLedgerEntry ADD BranchID int NOT NULL DEFAULT(1)');
    await migrate('db/migrations/add-employee-ledger-advance-repayment-reason.sql');
    await migrate('db/migrations/add-emp-ledger-entry-active-ref-unique.sql');
    await migrate('db/migrations/proposed-product-target-ledger.sql');
    await migrate('db/migrations/proposed-product-target-correction-link.sql');
    await migrate('db/migrations/proposed-product-target-claim-rollover.sql');
    await migrationPool.request().query('CREATE TABLE dbo.ProductTargetReleaseFixtureMarker(ID int PRIMARY KEY);');
    }finally{await migrationPool.close();}
    auth.paid=true;
    const {GET:availability}=await import('@/app/api/sales/product-target-availability/route');
    const probe=(id:number)=>availability(new NextRequest('http://localhost/api/sales/product-target-availability?expectedBranchId='+id));
    expect(await (await probe(1)).json()).toMatchObject({state:'off',available:false});
    vi.stubEnv('PRODUCT_TARGET_RELEASE_MODE','disposable');
    vi.stubEnv('PRODUCT_TARGET_RELEASE_SCOPES_JSON',JSON.stringify([{tenantId:tenant,branchId:1}]));
    vi.stubEnv('CI','true');
    vi.stubEnv('EMP_LEDGER_DUAL_WRITE_ENABLED','true');
    vi.stubEnv('CASHER_PRODUCT_TARGET_LEDGER_READ','1');
    for(const flag of ['POS_SALE_IDEMPOTENCY_ENABLED','PRODUCT_TARGET_LEDGER_ENABLED','PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED',
      'PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED','PRODUCT_TARGET_DASHBOARD_READ_ENABLED','PRODUCT_TARGET_DASHBOARD_ALLOCATIONS_ENABLED',
      'PRODUCT_TARGET_CLAIM_DASHBOARD_READ_ENABLED','PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED'])vi.stubEnv(flag,'true');
    expect(await (await probe(1)).json()).toMatchObject({branchId:1,state:'ready',available:true});
    expect((await probe(2)).status).toBe(403);
    await pool.request().query('DISABLE TRIGGER dbo.TR_ProductClaim_Immutable ON dbo.ProductTargetClaimRollover');
    try{expect(await (await probe(1)).json()).toMatchObject({state:'blocked',available:false});}
    finally{await pool.request().query('ENABLE TRIGGER dbo.TR_ProductClaim_Immutable ON dbo.ProductTargetClaimRollover');}
    await pool.request().query('DROP INDEX UX_ProductClaim_Reverse ON dbo.ProductTargetClaimRollover');
    try{expect(await (await probe(1)).json()).toMatchObject({state:'blocked',available:false});}
    finally{await pool.request().query('CREATE UNIQUE INDEX UX_ProductClaim_Reverse ON dbo.ProductTargetClaimRollover(OriginalMoveID) WHERE OriginalMoveID IS NOT NULL');}
    expect(await (await probe(1)).json()).toMatchObject({state:'ready',available:true});
    vi.stubEnv('PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED','false');
    expect(await (await probe(1)).json()).toMatchObject({state:'blocked',available:false});
    vi.stubEnv('PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED','true');
    const send=(body:Record<string,unknown>)=>salePost(new NextRequest('http://localhost/api/sales',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
    const counts=async()=>(await pool.request().query(`SELECT
      (SELECT COUNT(*) FROM dbo.TblinvServHead) AS heads,
      (SELECT COUNT(*) FROM dbo.TblCashMove) AS cash,
      (SELECT COUNT(*) FROM dbo.ProductTargetEarning) AS sources,
      (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry) AS ledger`)).recordset[0];
    try{
      for(const extracted of [true,false]){
        auth.extracted=extracted;
        const item={proId:45,empId:0,sPrice:500,qty:1,dis:10,disVal:50,bonus:0};
        const body={clientId:7,requestId:randomUUID(),productSellerEmpId:8,items:[item],grandTotal:450,payCash:450,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:450}],paymentMethodId:1,notes:'fixture product discount'};
        const before=await counts();
        const {productSellerEmpId:unused,...noSeller}=body;
        const missing=await send(noSeller);expect(missing.status).toBe(409);expect((await missing.json()).code).toBe('PRODUCT_SELLER_REQUIRED');
        expect(await counts()).toEqual(before);
        const mixed=await send({...body,requestId:randomUUID(),items:[item,{proId:39,empId:7,sPrice:200,qty:1,dis:0,disVal:0,bonus:0}],grandTotal:650,payCash:650,paymentAllocations:[{paymentMethodId:1,amount:650}]});
        expect(mixed.status).toBe(409);expect((await mixed.json()).code).toBe('PRODUCT_SELLER_NOT_APPLICABLE');
        expect(await counts()).toEqual(before);
        const wrong=await send({...body,requestId:randomUUID(),productSellerEmpId:7});
        expect(wrong.status).toBe(409);expect(await counts()).toEqual(before);
        await pool.request().query("EXEC(N'CREATE TRIGGER dbo.FixtureProductPostingFailure ON dbo.ProductTargetLedgerPosting AFTER INSERT AS THROW 51999, ''fixture product posting rollback'', 1;')");
        try{expect((await send({...body,requestId:randomUUID()})).status).toBe(500);expect(await counts()).toEqual(before);}
        finally{await pool.request().query('DROP TRIGGER dbo.FixtureProductPostingFailure');}
        const created=await send(body);expect(created.status).toBe(201);
        const id=(await created.json()).invID, params={params:Promise.resolve({id:String(id)})};
        const earning=(await pool.request().input('id',sql.Int,id).query(`SELECT e.SellerEmpID,e.OperatorUserID,e.NetMinor,e.EarnedMinor,e.ProvenCogsMinor,
          l.EntryReason,l.EntryDirection,l.Amount,l.CashMoveID,
          (SELECT SUM(GrandTolal) FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات') AS Cash
          FROM dbo.ProductTargetEarning e JOIN dbo.ProductTargetLedgerPosting p ON p.InvID=e.InvID
          JOIN dbo.TblEmpLedgerEntry l ON l.ID=p.LedgerEntryID WHERE e.InvID=@id AND p.Kind=N'credit'`)).recordset[0];
        expect(earning).toMatchObject({SellerEmpID:8,OperatorUserID:7,EntryReason:'product_target',EntryDirection:'credit',Amount:90,CashMoveID:null,Cash:450});
        expect([Number(earning.NetMinor),Number(earning.EarnedMinor),Number(earning.ProvenCogsMinor)]).toEqual([45000,9000,25000]);
        const after=await counts(),retry=await send(body);
        expect(retry.status).toBe(200);expect(await retry.json()).toMatchObject({invID:id,replayed:true});expect(await counts()).toEqual(after);
        vi.stubEnv('PRODUCT_TARGET_RELEASE_MODE','paused');
        expect(await (await probe(1)).json()).toMatchObject({state:'blocked'});
        const pausedReplay=await send(body);expect(pausedReplay.status).toBe(200);expect(await pausedReplay.json()).toMatchObject({invID:id,replayed:true});
        const pausedNew=await send({...noSeller,requestId:randomUUID()});expect(pausedNew.status).toBe(409);expect((await pausedNew.json()).code).toBe('PRODUCT_TARGET_RELEASE_BLOCKED');
        expect(await counts()).toEqual(after);
        vi.stubEnv('PRODUCT_TARGET_RELEASE_MODE','off');
        vi.stubEnv('PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED','false');
        expect(await (await probe(1)).json()).toMatchObject({state:'blocked'});
        const {getPartnerProductAllocationEvidence}=await import('@/lib/services/partnerProductAllocationEvidence');
        expect(await getPartnerProductAllocationEvidence(tenant,1,'2026-12')).toMatchObject({employees:[],cashSlices:[],settlements:[]});
        vi.stubEnv('PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED','true');
        vi.stubEnv('PRODUCT_TARGET_RELEASE_MODE','disposable');
        const conflict=await send({...body,productSellerEmpId:7});expect(conflict.status).toBe(409);expect(await counts()).toEqual(after);
        const pre=await versionPreview(new NextRequest('http://localhost/api/sales/'+id+'/versioned-reissue'),params);expect(pre.status).toBe(200);
        const preview=await pre.json();
        const reissue={...noSeller,correctionMode:'same_money_reissue',versionRequestId:randomUUID(),expectedRevisionToken:preview.revisionToken,reason:'same receipt product reissue'};
        const edited=await salePut(new NextRequest('http://localhost/api/sales/'+id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(reissue)}),params);
        expect(edited.status).toBe(200);expect(await counts()).toEqual(after);
        const link=(await pool.request().input('id',sql.Int,id).query("SELECT Kind,EffectiveCogsMinor FROM dbo.ProductTargetCorrectionLink WHERE InvID=@id")).recordset;
        expect(link).toHaveLength(1);expect(link[0].Kind).toBe('unchanged_credit');expect(Number(link[0].EffectiveCogsMinor)).toBe(25000);
        const cancelled=await saleDelete(new NextRequest('http://localhost/api/sales/'+id,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({reason:'fixture product refund',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:450}]})}),params);
        expect(cancelled.status).toBe(200);
        const final=(await pool.request().input('id',sql.Int,id).query(`SELECT p.Kind,l.EntryDirection,l.Amount,l.CashMoveID FROM dbo.ProductTargetLedgerPosting p JOIN dbo.TblEmpLedgerEntry l ON l.ID=p.LedgerEntryID WHERE p.InvID=@id ORDER BY p.PostingID`)).recordset;
        expect(final).toEqual([{Kind:'credit',EntryDirection:'credit',Amount:90,CashMoveID:null},{Kind:'reversal',EntryDirection:'debit',Amount:90,CashMoveID:null}]);
        const refundCash=(await pool.request().input('id',sql.Int,id).query(`SELECT SUM(c.GrandTolal) AS Net FROM dbo.TblCashMove c WHERE c.invID=@id AND c.invType=N'مبيعات'
          OR c.ReversalOfCashMoveId IN(SELECT ID FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات')`)).recordset[0].Net;
        expect(refundCash).toBe(0);
      }
    } finally {auth.paid=false;vi.unstubAllEnvs();}
  });

});
