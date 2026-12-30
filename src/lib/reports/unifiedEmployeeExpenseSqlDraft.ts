import 'server-only';
import type { ConnectionPool, Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { createHash } from 'node:crypto';
import { createUnifiedExpenseDraft, type ImmutableExpenseReceipt } from './unifiedEmployeeExpenseDraftTransaction';
import { type EmployeeExpenseScope, type ExpenseSourceSlice, type UnifiedExpenseIntent, type UnifiedExpensePlan } from './unifiedEmployeeExpenseAllocation';
import {verifyInitialCreditDebt} from './unifiedEmployeeInitialCreditDebtDraft';
import { readVersionedOrdinaryCreditEvidence, type OrdinaryCreditRevisionProof } from './unifiedEmployeeOrdinaryCreditEvidenceDraft';
import { proveCrossBranchSettlementIncomingSource } from './unifiedEmployeeCrossBranchSettlementEvidenceDraft';
import { proveCarryoverIncomingSource } from './unifiedEmployeeCarryoverEvidenceDraft';
import { proveUnifiedProductSourceGroups, appendUnifiedProductAllocation, proveUnifiedProductExpenseReplay } from './unifiedEmployeeProductBridgeDraft';
import { singleUnifiedExpenseScopeLockSql, lockUnifiedExpenseEmployeeLedgerSql } from './unifiedEmployeeExpenseDraftLockSql';

/** Fixed OFF until all product claim/read/write/transfer/reversal and report
 * lifecycle gates, migration, authorization and production readiness pass.
 * No request or environment can enable this partial adapter. */
export { UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE } from './unifiedEmployeeExpenseDraftPolicy';
const fail=(m:string):never=>{throw Object.assign(new Error(m),{statusCode:409});};
function exactInt(v:unknown,signed=false):number {
  if((typeof v!=='number'&&!(typeof v==='string'&&/^-?\d+$/.test(v))))return fail('Invalid database integer evidence');
  const n=Number(v);
  if(!Number.isSafeInteger(n)||(!signed&&n<0))return fail('Invalid database minor-unit evidence');
  return n;
}
function id(v:unknown):number {const n=exactInt(v);if(n<=0)return fail('Invalid database identity');return n;}
function hash(fingerprint:string){return createHash('sha256').update(fingerprint,'utf8').digest();}
function bind(tx:Transaction,s:EmployeeExpenseScope){
  return new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId)
    .input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth);
}
async function balance(tx:Transaction,s:EmployeeExpenseScope):Promise<number>{
  const r=await bind(tx,s).query(`
    SELECT COALESCE(SUM(CASE WHEN l.EntryDirection=N'credit' THEN CONVERT(decimal(38,0),l.Amount*100)
      WHEN l.EntryDirection=N'debit' THEN -CONVERT(decimal(38,0),l.Amount*100) ELSE 0 END),0) AS BalanceMinor,
      COALESCE(SUM(CASE WHEN l.EntryDirection IS NULL OR l.EntryDirection NOT IN(N'credit',N'debit') OR l.Amount IS NULL OR l.Amount<0
        OR l.Amount*100<>TRY_CONVERT(bigint,l.Amount*100) THEN 1 ELSE 0 END),0) AS InvalidCount
    FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
    WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.IsVoided=0 AND (l.PayrollMonth=@month OR
      (l.PayrollMonth IS NULL AND l.EntryDate>=CONVERT(date,@month+N'-01') AND l.EntryDate<DATEADD(month,1,CONVERT(date,@month+N'-01'))));
  `);
  if(r.recordset.length!==1||exactInt(r.recordset[0].InvalidCount)!==0)return fail('Employee ledger balance evidence invalid');
  return exactInt(r.recordset[0].BalanceMinor,true);
}
export { balance as readUnifiedEmployeeExpenseDraftBalance };
const directReasons:ReadonlySet<string>=new Set(['employee_funding','tip','hourly_wage','monthly_salary','target','commission','bonus']);
async function readSources(tx:Transaction,s:EmployeeExpenseScope,actorUserId:number,productPostingBySlice:Map<number,number>):Promise<ExpenseSourceSlice[]>{
  const locked=await bind(tx,s).query(lockUnifiedExpenseEmployeeLedgerSql);
  if(locked.recordset.some(row=>!row.IsVoided&&String(row.RefType??'').startsWith('ProductTargetClaimRollover:')))return fail('Legacy retail claim lifecycle adapter is not ready');
  const reversedRoots=new Set<number>();
  for(const row of locked.recordset){
    if(row.IsVoided||row.EntryReason!=='product_target_reversal')continue;
    const productScope={tenantId:s.tenantId,branchId:s.branchId,actorUserId};
    const {readProductPostingById}=await import('@/lib/services/productTargetLedgerService');
    const reversal=await readProductPostingById(tx,productScope,id(row.RefID));
    if(reversal.Kind!=='reversal'||reversal.OriginalPostingID===null||reversal.LedgerEntryID!==id(row.ID)||reversal.SellerEmpID!==s.employeeId||reversal.PayrollMonth!==s.payrollMonth)return fail('Retail reversal ledger identity mismatch');
    const original=await readProductPostingById(tx,productScope,reversal.OriginalPostingID);
    const {readUnifiedProductCreditReversalDraft}=await import('./unifiedEmployeeProductCreditReversalDraft');
    const proof=await readUnifiedProductCreditReversalDraft(tx,productScope,original);
    if(!proof||proof.ledgerEntryId!==reversal.LedgerEntryID||reversedRoots.has(original.LedgerEntryID))return fail('Retail reversal lacks exact immutable source reduction');
    reversedRoots.add(original.LedgerEntryID);
  }
  const r=await bind(tx,s).query(`
    SELECT TOP(1001) x.SourceSliceID,x.CreditLedgerEntryID,x.CreditMinor,x.OriginalSliceMinor,x.SourceKind,x.CostCenter,
      x.OriginCreditEntryID,x.OriginBranchID,x.OriginPayrollMonth,x.ParentTransferLineID,x.InitialBalanceBeforeMinor,x.InitialBalanceAfterMinor,x.InitialDebtAbsorbedMinor,
      c.ID AS LedgerCreditID,c.EntryDirection,c.EntryReason,c.IsVoided,c.Amount*100 AS ActualCreditMinor,
      COALESCE(a.Reduced,0)+COALESCE(d.Reduced,0) AS Reduced,COALESCE(a.Consumed,0) AS Consumed
    FROM dbo.EmployeeExpenseAllocationSource x WITH(UPDLOCK,HOLDLOCK)
    LEFT JOIN dbo.TblEmpLedgerEntry c WITH(UPDLOCK,HOLDLOCK) ON c.ID=x.CreditLedgerEntryID AND c.EmpID=x.EmpID AND c.BranchID=x.BranchID
      AND (c.PayrollMonth=x.PayrollMonth OR (c.PayrollMonth IS NULL AND c.EntryDate>=CONVERT(date,x.PayrollMonth+N'-01')
        AND c.EntryDate<DATEADD(month,1,CONVERT(date,x.PayrollMonth+N'-01'))))
    OUTER APPLY (
      SELECT SUM(CASE WHEN l.LineKind=N'reduce' THEN CAST(l.AmountMinor AS decimal(38,0)) ELSE 0 END) AS Reduced,
        SUM(CASE WHEN l.LineKind=N'consume' THEN CAST(l.AmountMinor AS decimal(38,0)) WHEN l.LineKind=N'restore' THEN -CAST(l.AmountMinor AS decimal(38,0)) ELSE 0 END) AS Consumed
      FROM dbo.EmployeeExpenseAllocationLine l WITH(UPDLOCK,HOLDLOCK)
      WHERE l.SourceSliceID=x.SourceSliceID AND l.TenantID=x.TenantID AND l.BranchID=x.BranchID AND l.EmpID=x.EmpID AND l.PayrollMonth=x.PayrollMonth
    ) a
    OUTER APPLY(SELECT SUM(CASE WHEN q.LineKind=N'reduce' THEN CONVERT(decimal(38,0),q.AmountMinor) WHEN q.LineKind=N'restore-reduction' THEN -CONVERT(decimal(38,0),q.AmountMinor) ELSE 0 END) AS Reduced
       FROM dbo.EmployeeExpensePayrollDeductionLine q WITH(UPDLOCK,HOLDLOCK)
       WHERE q.SourceSliceID=x.SourceSliceID AND q.TenantID=x.TenantID AND q.BranchID=x.BranchID AND q.EmpID=x.EmpID AND q.PayrollMonth=x.PayrollMonth) d
    WHERE x.TenantID=@tenant AND x.BranchID=@branch AND x.EmpID=@emp AND x.PayrollMonth=@month
    ORDER BY x.SourceSliceID;
  `);
  if(r.recordset.length>1000)return fail('Expense source proof exceeds bounded draft limit');
  const sources:ExpenseSourceSlice[]=[];const creditVersions=new Map<number,OrdinaryCreditRevisionProof|null>();
  for(const row of r.recordset){
    const originalIssueMinor=id(row.CreditMinor),originalSliceMinor=id(row.OriginalSliceMinor),creditId=id(row.CreditLedgerEntryID);
    const kind=String(row.SourceKind),center=String(row.CostCenter);
    if(['target','hourly_wage'].includes(kind)&&!creditVersions.has(creditId))creditVersions.set(creditId,await readVersionedOrdinaryCreditEvidence(tx,s,creditId));
    const revision=creditVersions.get(creditId),versionSlice=revision?.slices.get(id(row.SourceSliceID));
    let creditMinor=originalIssueMinor,creditReduced=0;
    if(revision){
      if(revision.kind!==kind||!versionSlice||versionSlice.originalMinor!==originalSliceMinor||originalIssueMinor!==originalSliceMinor)return fail('Versioned ordinary expense source identity changed');
      creditMinor=revision.issuedMinor;creditReduced=versionSlice.creditReducedMinor;
    }else if(id(row.LedgerCreditID)!==creditId||exactInt(row.ActualCreditMinor)!==originalIssueMinor||row.EntryDirection!=='credit')
      return fail('Expense source no longer proves its positive ledger credit');
    // Direct current-month product credits require exact synchronized claim
    // proof; typed transfer and reversal lifecycle remain explicitly blocked.
    const pairedCarryover=kind==='carryover'&&row.ParentTransferLineID!==null;
    const pairedSettlement=kind==='settlement'&&row.ParentTransferLineID!==null;
    if((row.ParentTransferLineID!==null&&!pairedCarryover&&!pairedSettlement)||
      ((kind==='settlement'||kind==='carryover')&&center!=='unknown'&&!pairedCarryover&&!pairedSettlement))
      return fail('Retail/cross-branch transfer lifecycle adapter is not ready');
    const legacyUnknown=(kind==='settlement'||kind==='carryover')&&center==='unknown';
    if(!revision&&((legacyUnknown||pairedCarryover||pairedSettlement)?row.EntryReason!=='settlement':(!directReasons.has(kind)&&kind!=='product_target')||row.EntryReason!==kind))
      return fail('Expense source ledger reason mismatch');
    const reducedRaw=exactInt(row.Reduced),consumed=exactInt(row.Consumed);
    let reduced=reducedRaw;
    if(row.IsVoided&&['employee_funding','tip'].includes(kind)){
      const {proveUnifiedCashCreditReversalSourceDraft}=await import('./unifiedEmployeeCashCreditReversalDraft');
      const retired=await proveUnifiedCashCreditReversalSourceDraft(tx,s,creditId);
      if(retired!==originalSliceMinor||reducedRaw<retired)return fail('Cash credit reversal source retirement mismatch');
      reduced=reducedRaw-retired; // original void already removes credit: never subtract twice.
    }
    const initialDebt=verifyInitialCreditDebt({before:row.InitialBalanceBeforeMinor,after:row.InitialBalanceAfterMinor,debt:row.InitialDebtAbsorbedMinor,creditMinor:originalSliceMinor});
    if(reduced>originalSliceMinor||consumed>originalSliceMinor)return fail('Expense source consumption exceeds original slice');
    if(pairedCarryover){
      await proveCarryoverIncomingSource(tx,s,{sourceSliceId:id(row.SourceSliceID),sourceLedgerId:id(row.CreditLedgerEntryID),parentLineId:id(row.ParentTransferLineID),creditMinor,
        sliceMinor:originalSliceMinor,center,originId:row.OriginCreditEntryID,originBranch:row.OriginBranchID,originMonth:row.OriginPayrollMonth,reducedMinor:reduced,allowRetailDraft:center==='retail-product'});
    }
    if(pairedSettlement)await proveCrossBranchSettlementIncomingSource(tx,s,{sourceSliceId:id(row.SourceSliceID),sourceLedgerId:id(row.CreditLedgerEntryID),parentLineId:id(row.ParentTransferLineID),
      creditMinor,sliceMinor:originalSliceMinor,center,originId:row.OriginCreditEntryID,originBranch:row.OriginBranchID,originMonth:row.OriginPayrollMonth,reducedMinor:reduced,allowRetailDraft:center==='retail-product'});
    if(kind==='product_target'){
      if(reversedRoots.has(creditId)&&reduced!==originalSliceMinor)return fail('Retail reversal does not retire entire original source capacity');
      if(center!=='retail-product'||row.IsVoided||originalSliceMinor!==creditMinor||id(row.OriginCreditEntryID)!==id(row.CreditLedgerEntryID)
        ||id(row.OriginBranchID)!==s.branchId||String(row.OriginPayrollMonth)!==s.payrollMonth)
        return fail('Direct product source identity is incomplete');

    }
    sources.push({scope:s,sourceSliceId:id(row.SourceSliceID),creditEntryId:id(row.CreditLedgerEntryID),
      creditDirection:'credit',kind:kind as ExpenseSourceSlice['kind'],creditMinor,originalSliceMinor,
      netCapacityMinor:revision?Math.max(0,originalSliceMinor-creditReduced-reduced-initialDebt):row.IsVoided?0:Math.max(0,originalSliceMinor-reduced-initialDebt),consumedMinor:consumed,
      ...((revision&&creditReduced>0)||row.IsVoided||reversedRoots.has(creditId)?{creditAdjustmentDeficitMinor:Math.max(0,consumed+reduced+initialDebt-(row.IsVoided&&!revision?0:originalSliceMinor-creditReduced))}:{}),
      costCenter:center as ExpenseSourceSlice['costCenter'],originCreditEntryId:row.OriginCreditEntryID===null?null:id(row.OriginCreditEntryID),
      originScope:row.OriginCreditEntryID===null?null:{...s,branchId:id(row.OriginBranchID),payrollMonth:String(row.OriginPayrollMonth)},
    });
  }
  if(locked.recordset.some(row=>!row.IsVoided&&row.EntryReason==='product_target'&&!sources.some(s=>s.kind==='product_target'&&s.creditEntryId===id(row.ID))))
    return fail('Product credit has no new immutable source proof; historical attribution prohibited');
  for(const [ledgerId,revision] of creditVersions)if(revision&&(sources.filter(s=>s.creditEntryId===ledgerId).length!==revision.slices.size||[...revision.slices.keys()].some(id=>!sources.some(s=>s.sourceSliceId===id))))return fail('Versioned ordinary source issuance is incomplete');
  await proveUnifiedProductSourceGroups(tx,s,actorUserId,sources,productPostingBySlice);
  return sources;
}
export { readSources as readUnifiedEmployeeExpenseDraftSources };
async function proveCashLedger(tx:Transaction,intent:UnifiedExpenseIntent,cashMoveId:number){
  const r=await bind(tx,intent.scope).input('cashId',sql.Int,cashMoveId).input('amountMinor',sql.BigInt,intent.amountMinor)
    .input('category',sql.Int,intent.categoryId).input('method',sql.Int,intent.paymentMethodId)
    .input('dayId',sql.Int,intent.businessDayId).input('shiftId',sql.Int,intent.shiftMoveId).query(`
    SELECT TOP(2) cm.ID AS CashMoveID,l.ID AS LedgerDebitID,cm.invID
    FROM dbo.TblCashMove cm WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) ON l.CashMoveID=cm.ID
    JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
    JOIN dbo.TblExpINCat cat WITH(HOLDLOCK) ON cat.ExpINID=cm.ExpINID AND cat.TenantId=@tenant AND cat.ExpINType=N'مصروفات'
    JOIN dbo.TblPaymentMethods pm WITH(HOLDLOCK) ON pm.PaymentID=cm.PaymentMethodID AND pm.TenantId=@tenant
    WHERE cm.ID=@cashId AND cm.BranchID=@branch AND cm.ExpINID=@category AND cm.PaymentMethodID=@method AND cm.BusinessDayID=@dayId AND cm.ShiftMoveID=@shiftId
      AND cm.GrandTolal*100=@amountMinor AND cm.inOut=N'out' AND cm.invType=N'مصروفات'
      AND ISNULL(cm.IsReversed,0)=0 AND cm.ReversalOfCashMoveId IS NULL
      AND l.BranchID=@branch AND l.EmpID=@emp AND l.EntryDirection=N'debit' AND l.EntryReason=N'advance'
      AND l.IsVoided=0 AND l.Amount*100=@amountMinor AND l.EntryDate=CONVERT(date,cm.invDate)
      AND (l.PayrollMonth=@month OR (l.PayrollMonth IS NULL AND l.EntryDate>=CONVERT(date,@month+N'-01') AND l.EntryDate<DATEADD(month,1,CONVERT(date,@month+N'-01'))))
      AND l.RefType=N'TblCashMove' AND l.RefID=cm.ID
      AND 1=(SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry other WITH(UPDLOCK,HOLDLOCK) WHERE other.CashMoveID=cm.ID AND other.IsVoided=0);
  `);
  if(r.recordset.length!==1)return fail('Linked canonical employee expense proof unavailable');
  return {cashMoveId:id(r.recordset[0].CashMoveID),ledgerDebitId:id(r.recordset[0].LedgerDebitID),invID:id(r.recordset[0].invID)};
}
async function proveEventLines(tx:Transaction,s:EmployeeExpenseScope,eventId:number,amount:number){
 const r=await bind(tx,s).input('eventId',sql.BigInt,eventId).query(`
   SELECT COUNT_BIG(*) AS LineCount,COALESCE(SUM(CONVERT(decimal(38,0),AmountMinor)),0) AS Total
   FROM dbo.EmployeeExpenseAllocationLine WITH(UPDLOCK,HOLDLOCK)
   WHERE EventID=@eventId AND TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month;
 `);
 if(r.recordset.length!==1||exactInt(r.recordset[0].LineCount)<1||exactInt(r.recordset[0].Total)!==amount)
   return fail('Immutable expense allocation lines do not conserve receipt amount');
 return exactInt(r.recordset[0].LineCount);
}
async function append(tx:Transaction,intent:UnifiedExpenseIntent,fingerprint:string,posted:{cashMoveId:number;ledgerDebitId:number},plan:UnifiedExpensePlan,actorUserId:number):Promise<ImmutableExpenseReceipt>{
 const r=await bind(tx,intent.scope).input('requestId',sql.UniqueIdentifier,intent.requestId).input('hash',sql.VarBinary(32),hash(fingerprint))
   .input('cashId',sql.Int,posted.cashMoveId).input('ledgerId',sql.Int,posted.ledgerDebitId).input('amount',sql.BigInt,intent.amountMinor)
   .input('before',sql.BigInt,plan.balanceBeforeMinor).input('after',sql.BigInt,plan.balanceAfterMinor)
   .input('state',sql.NVarChar(40),plan.status).input('creditDebt',sql.BigInt,plan.unreconciledCreditDebtMinor??0).input('actor',sql.Int,actorUserId).query(`
   INSERT dbo.EmployeeExpenseAllocationEvent(TenantID,BranchID,EmpID,PayrollMonth,RequestID,IntentHash,Kind,LedgerEntryID,CashMoveID,AmountMinor,
     BalanceBeforeMinor,BalanceAfterMinor,SourceStatus,UnreconciledCreditDebtMinor,ActorUserID)
   OUTPUT INSERTED.EventID
   VALUES(@tenant,@branch,@emp,@month,@requestId,@hash,N'expense',@ledgerId,@cashId,@amount,@before,@after,@state,@creditDebt,@actor);
 `);
 const eventId=id(r.recordset[0]?.EventID);
 for(const [i,slice] of plan.slices.entries()){
   await bind(tx,intent.scope).input('eventId',sql.BigInt,eventId).input('sourceId',sql.BigInt,slice.sourceSliceId)
     .input('ordinal',sql.Int,i+1).input('amount',sql.BigInt,slice.amountMinor)
     .input('lineKind',sql.NVarChar(32),slice.sourceSliceId===null?slice.kind:'consume').query(`
       INSERT dbo.EmployeeExpenseAllocationLine(EventID,TenantID,BranchID,EmpID,PayrollMonth,SourceSliceID,Ordinal,AmountMinor,LineKind)
       VALUES(@eventId,@tenant,@branch,@emp,@month,@sourceId,@ordinal,@amount,@lineKind);
     `);
 }
 if(await proveEventLines(tx,intent.scope,eventId,intent.amountMinor)!==plan.slices.length)return fail('Immutable expense allocation line count mismatch');
 return {fingerprint,cashMoveId:posted.cashMoveId,ledgerDebitId:posted.ledgerDebitId,allocationEventId:eventId,reversed:false};
}
export type CanonicalDraftExpenseResult={cashMoveId:number;invID:number;idempotentReplay:boolean};

/** The application route passes its existing canonical writer callback. A
 * disposable fixture can invoke this function directly; public production route
 * is fixed OFF. No alternate cash writer is implemented here. */
export async function executeUnifiedEmployeeExpenseSqlDraft<T extends CanonicalDraftExpenseResult>(input:{
 db:ConnectionPool;intent:UnifiedExpenseIntent;actorUserId:number;
 signedTenantId:string;signedActiveBranchId:number;
 authorizeSignedScope:()=>Promise<void>;
 verifyOperationalContext:(tx:Transaction)=>Promise<void>;
 postCanonicalExpense:(tx:Transaction)=>Promise<T>;
 replayResult:(receipt:{cashMoveId:number;ledgerDebitId:number;invID:number})=>T;
}):Promise<T>{
 const {intent,db}=input;
 if(input.signedTenantId.toLowerCase()!==intent.scope.tenantId.toLowerCase()||input.signedActiveBranchId!==intent.scope.branchId
   ||!Number.isSafeInteger(input.actorUserId)||input.actorUserId<=0)return fail('Signed employee expense scope mismatch');
 let canonicalResult:T|undefined,replayInvID:number|undefined;
 const productPostingBySlice=new Map<number,number>();
 const result=await createUnifiedExpenseDraft({
   async withSerializableTransaction(run){
     const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
     let phase='begin';
     try{const value=await run({
       async authorizeAndAcquireScopeLocks(){
         phase='signed-authorization';await input.authorizeSignedScope();
         phase='scope-lock';
         await bind(tx,intent.scope).input('request',sql.UniqueIdentifier,intent.requestId).query(singleUnifiedExpenseScopeLockSql);
       },
       async findReceipt(tenantId,requestId){
         phase='existing-receipt-proof';
         const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('request',sql.UniqueIdentifier,requestId).query(`
           SELECT TOP(2) EventID,BranchID,EmpID,PayrollMonth,IntentHash,Kind,LedgerEntryID,CashMoveID,AmountMinor,ActorUserID,
             CASE WHEN EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent rev WITH(UPDLOCK,HOLDLOCK) WHERE rev.OriginalEventID=ev.EventID) THEN 1 ELSE 0 END AS Reversed
           FROM dbo.EmployeeExpenseAllocationEvent ev WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND RequestID=@request;
         `);
         if(r.recordset.length===0)return null;
         const row=r.recordset[0];
         if(r.recordset.length!==1||row.Kind!=='expense'||id(row.BranchID)!==intent.scope.branchId||id(row.EmpID)!==intent.scope.employeeId||
           row.PayrollMonth!==intent.scope.payrollMonth||id(row.ActorUserID)!==input.actorUserId||exactInt(row.AmountMinor)!==intent.amountMinor)return fail('Conflicting expense replay scope');
         // Canonical hash verification happens before exposing the original receipt.
         const {canonicalUnifiedExpenseIntent}=await import('./unifiedEmployeeExpenseAllocation');
         const fingerprint=canonicalUnifiedExpenseIntent(intent);
         if(!Buffer.isBuffer(row.IntentHash)||!row.IntentHash.equals(hash(fingerprint)))return fail('Conflicting expense replay identity');
         if(row.Reversed)return fail('Reversed draft expense lifecycle is not ready');
         const proof=await proveCashLedger(tx,intent,id(row.CashMoveID));
         const ledgerDebitId=id(row.LedgerEntryID),eventId=id(row.EventID);
         if(proof.ledgerDebitId!==ledgerDebitId)return fail('Expense replay ledger link mismatch');
         await proveEventLines(tx,intent.scope,eventId,intent.amountMinor);
         await proveUnifiedProductExpenseReplay(tx,intent.scope,{expenseRequestId:intent.requestId,ledgerDebitId,eventId});replayInvID=proof.invID;
         return {fingerprint,cashMoveId:proof.cashMoveId,ledgerDebitId,allocationEventId:eventId,reversed:false};
       },
       async assertNewWriteOperationalContext(){phase='operational-context';await input.verifyOperationalContext(tx);},
       async readLockedSourceProjection(){
         phase='source-projection';
         return {sources:await readSources(tx,intent.scope,input.actorUserId,productPostingBySlice),balanceBeforeMinor:await balance(tx,intent.scope)};
       },
       async postOneCanonicalExpense(){
         phase='canonical-cash-ledger';
         canonicalResult=await input.postCanonicalExpense(tx);
         if(canonicalResult.idempotentReplay)return fail('Legacy expense replay cannot be assigned new historical slices');
         const proof=await proveCashLedger(tx,intent,canonicalResult.cashMoveId);
         if(proof.invID!==canonicalResult.invID)return fail('Canonical expense invoice identity mismatch');
         return {scope:intent.scope,amountMinor:intent.amountMinor,cashMoveId:proof.cashMoveId,ledgerDebitId:proof.ledgerDebitId,
           ledgerCashMoveId:proof.cashMoveId,direction:'debit',entryReason:'advance'};
       },
       async readLockedBalance(){phase='balance-conservation';return balance(tx,intent.scope);},
       async appendImmutableReceiptAndSlices(command,fingerprint,posted,plan){
         phase='immutable-receipt';
         const byPosting=new Map<number,number>();
         for(const slice of plan.slices){
           if(slice.costCenter!=='retail-product')continue;
           const postingId=productPostingBySlice.get(slice.sourceSliceId??-1);
           if(postingId===undefined)return fail('Product allocation lacks exact product posting');
           const n=(byPosting.get(postingId)??0)+slice.amountMinor;
           if(!Number.isSafeInteger(n))return fail('Product allocation amount exceeds exact range');
           byPosting.set(postingId,n);
         }
         for(const [postingId,amountMinor] of byPosting)await appendUnifiedProductAllocation(tx,command.scope,input.actorUserId,{expenseRequestId:command.requestId,
             postingId,ledgerDebitId:posted.ledgerDebitId,amountMinor});
         return append(tx,command,fingerprint,posted,plan,input.actorUserId);
       },
     });phase='commit';await tx.commit();return value;}catch(error){try{await tx.rollback();}catch{/* already rolled back */}
       if((error as {code?:string})?.code==='ETIMEOUT')console.error('[unified expense draft] SQL timeout phase',phase);
       throw error;}
   },
 },intent);
 if(result.kind==='replayed'){
   if(replayInvID===undefined)return fail('Missing replay invoice identity');
   return input.replayResult({cashMoveId:result.receipt.cashMoveId,ledgerDebitId:result.receipt.ledgerDebitId,invID:replayInvID});
 }
 if(canonicalResult===undefined)return fail('Missing canonical expense result');
 return canonicalResult;
}
