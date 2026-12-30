import 'server-only';
import {createHash} from 'node:crypto';
import type { Transaction } from 'mssql';
import {sql} from '@/lib/db';
import {applyEmployeeMonthCarryover,applyEmployeeMonthCarryoverReversal,type MonthCarryoverCommand} from '@/lib/services/employeeMonthCarryoverService';
import {lockUnifiedExpenseCreditScope} from './unifiedEmployeeExpenseCreditDraft';
import {readUnifiedEmployeeExpenseDraftBalance,readUnifiedEmployeeExpenseDraftSources} from './unifiedEmployeeExpenseSqlDraft';
import {planUnifiedEmployeeExpense,type EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
import {planUnifiedCarryoverSources} from './unifiedEmployeeCarryoverDraft';

const fail=(m:string):never=>{throw new Error(m);};
const uuid=(s:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
function exact(v:unknown,signed=false){const n=Number(v);if(v===null||v===undefined||!Number.isSafeInteger(n)||(!signed&&n<0))return fail('Invalid exact carryover currency/identity');return n;}
function id(v:unknown){const n=exact(v);if(n<=0)return fail('Missing carryover identity');return n;}
function cents(n:number){const m=Math.round(n*100);if(!Number.isSafeInteger(m)||Math.abs(n*100-m)>1e-6)return fail('Fractional carryover minor amount');return m;}
const bind=(tx:Transaction,s:EmployeeExpenseScope)=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth);
function hash(v:string){return createHash('sha256').update(v,'utf8').digest();}
function requestId(group:string,kind:string){if(kind==='transfer-out')return group.toLowerCase();const h=hash('unified-employee-carryover-v1:'+group.toLowerCase()+':'+kind).toString('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;}
function scope(p:MonthCarryoverCommand,destination=false):EmployeeExpenseScope{return{tenantId:p.tenantId,branchId:p.branchId,employeeId:p.empId,payrollMonth:destination?p.destinationMonth:p.sourceMonth};}
function intent(p:MonthCarryoverCommand){return JSON.stringify(['unified-employee-carryover-v1',p.tenantId.toLowerCase(),p.branchId,p.empId,p.sourceMonth,p.destinationMonth,
  p.requestKey.toLowerCase(),cents(p.amount),cents(p.expectedSourceBalance),cents(p.expectedDestinationBalance),p.userId]);}

async function provePair(tx:Transaction,p:MonthCarryoverCommand){
 const r=await bind(tx,scope(p)).input('dest',sql.Char(7),p.destinationMonth).input('ref',sql.NVarChar(80),'MonthCarryover:'+p.requestKey.toLowerCase()).input('amount',sql.BigInt,cents(p.amount))
  .query(`
   IF (SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry WITH(UPDLOCK,HOLDLOCK) WHERE RefType=@ref AND EmpID=@emp AND BranchID=@branch)<>2 THROW 51524,'Carryover pair identity ambiguous',1;
   SELECT TOP(3) l.ID,l.EntryDirection,l.PayrollMonth FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
   WHERE l.EmpID=@emp AND l.BranchID=@branch AND l.RefType=@ref AND l.EntryReason=N'settlement' AND l.Amount*100=@amount AND l.IsVoided=0
     AND l.CashMoveID IS NULL AND l.AttendanceID IS NULL AND l.RefID IS NULL AND
     ((l.EntryDirection=N'debit' AND l.PayrollMonth=@month AND l.EntryDate=EOMONTH(CONVERT(date,@month+N'-01')))
      OR(l.EntryDirection=N'credit' AND l.PayrollMonth=@dest AND l.EntryDate=CONVERT(date,@dest+N'-01'))); `);
 const debit=r.recordset.find(x=>x.EntryDirection==='debit'),credit=r.recordset.find(x=>x.EntryDirection==='credit');
 if(r.recordset.length!==2||!debit||!credit)return fail('Carryover lacks exact canonical paired ledger entries');
 return{sourceEntryId:id(debit.ID),destinationEntryId:id(credit.ID)};
}
async function createEvent(tx:Transaction,s:EmployeeExpenseScope,p:MonthCarryoverCommand,kind:'transfer-out'|'transfer-in',ledgerId:number,before:number,after:number,status:string){
 const r=await bind(tx,s).input('request',sql.UniqueIdentifier,requestId(p.requestKey,kind)).input('hash',sql.VarBinary(32),hash(intent(p))).input('kind',sql.NVarChar(32),kind)
  .input('ledger',sql.Int,ledgerId).input('amount',sql.BigInt,cents(p.amount)).input('before',sql.BigInt,before).input('after',sql.BigInt,after)
  .input('state',sql.NVarChar(40),status).input('actor',sql.Int,p.userId).input('group',sql.UniqueIdentifier,p.requestKey).query(`
  INSERT dbo.EmployeeExpenseAllocationEvent(TenantID,BranchID,EmpID,PayrollMonth,RequestID,IntentHash,Kind,LedgerEntryID,CashMoveID,AmountMinor,
    BalanceBeforeMinor,BalanceAfterMinor,SourceStatus,ActorUserID,TransferGroupID) OUTPUT INSERTED.EventID
  VALUES(@tenant,@branch,@emp,@month,@request,@hash,@kind,@ledger,NULL,@amount,@before,@after,@state,@actor,@group);`);
 return id(r.recordset[0]?.EventID);
}
async function line(tx:Transaction,s:EmployeeExpenseScope,eventId:number,sourceId:number,amount:number,kind:'consume'|'introduce'|'reduce',ordinal:number){
 const r=await bind(tx,s).input('event',sql.BigInt,eventId).input('source',sql.BigInt,sourceId).input('amount',sql.BigInt,amount).input('kind',sql.NVarChar(32),kind).input('ordinal',sql.Int,ordinal).query(`
  INSERT dbo.EmployeeExpenseAllocationLine(EventID,TenantID,BranchID,EmpID,PayrollMonth,SourceSliceID,Ordinal,AmountMinor,LineKind) OUTPUT INSERTED.AllocationLineID
  VALUES(@event,@tenant,@branch,@emp,@month,@source,@ordinal,@amount,@kind);`);
 return id(r.recordset[0]?.AllocationLineID);
}
async function checkTotal(tx:Transaction,s:EmployeeExpenseScope,eventId:number,kind:'consume'|'introduce',amount:number){
 const r=await bind(tx,s).input('event',sql.BigInt,eventId).input('kind',sql.NVarChar(32),kind).query(`
   SELECT COALESCE(SUM(CONVERT(decimal(38,0),AmountMinor)),0) AS Total FROM dbo.EmployeeExpenseAllocationLine WITH(UPDLOCK,HOLDLOCK)
   WHERE EventID=@event AND TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND LineKind=@kind;`);
 if(exact(r.recordset[0]?.Total)!==amount)return fail('Carryover event slice total differs from the canonical pair');
}

/** Same generic noncash pair exactly once. Caller owns serializable TX and
 * authorization. Runtime not wired until retail claim suballocation, all
 * reversal paths and source completeness reviewed. No new money effects. */
export async function executeUnifiedCarryoverDraft(tx:Transaction,p:MonthCarryoverCommand,authorize:()=>Promise<void>){
 if(!uuid(p.requestKey)||!uuid(p.tenantId)||!Number.isSafeInteger(p.userId)||p.userId<=0||!Number.isSafeInteger(p.empId)||p.empId<=0||
    !Number.isSafeInteger(p.branchId)||p.branchId<=0||!/^\d{4}-(0[1-9]|1[0-2])$/.test(p.sourceMonth)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(p.destinationMonth)||
    p.sourceMonth<'2026-12'||p.destinationMonth<=p.sourceMonth||cents(p.amount)<=0)return fail('Invalid unified carryover command');
 await authorize();
 const source=scope(p),dest=scope(p,true),amount=cents(p.amount);
 await bind(tx,source).input('key',sql.UniqueIdentifier,p.requestKey).query(`
   IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51522,'Carryover requires existing transaction',1;
   DECLARE @result int,@resource nvarchar(255)=N'EmployeeExpenseRequest:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+LOWER(CONVERT(nvarchar(36),@key));
   EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
   IF @result<0 THROW 51523,'Carryover request lock unavailable',1;`);
 await lockUnifiedExpenseCreditScope(tx,source);await lockUnifiedExpenseCreditScope(tx,dest);
 const existing=await bind(tx,source).input('group',sql.UniqueIdentifier,p.requestKey).query(`
   SELECT TOP(5) EventID,Kind,IntentHash,LedgerEntryID,AmountMinor,PayrollMonth,EmpID,BranchID,ActorUserID
   FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND TransferGroupID=@group ORDER BY EventID;`);
 if(existing.recordset.length){
   const out=existing.recordset.find(x=>x.Kind==='transfer-out'),incoming=existing.recordset.find(x=>x.Kind==='transfer-in');
   if(existing.recordset.length!==2||!out||!incoming||out.PayrollMonth!==p.sourceMonth||incoming.PayrollMonth!==p.destinationMonth||
     existing.recordset.some(x=>id(x.EmpID)!==p.empId||id(x.BranchID)!==p.branchId||id(x.ActorUserID)!==p.userId||exact(x.AmountMinor)!==amount||!Buffer.isBuffer(x.IntentHash)||!x.IntentHash.equals(hash(intent(p)))))
      return fail('Conflicting/reversed carryover replay');
   const pair=await provePair(tx,p);
   if(pair.sourceEntryId!==id(out.LedgerEntryID)||pair.destinationEntryId!==id(incoming.LedgerEntryID))return fail('Carryover replay ledger identity changed');
   await checkTotal(tx,source,id(out.EventID),'consume',amount);await checkTotal(tx,dest,id(incoming.EventID),'introduce',amount);
   return{...pair,amount:p.amount,idempotentReplay:true};
 }
 const clash=await bind(tx,source).input('key',sql.UniqueIdentifier,p.requestKey).query("SELECT TOP(1) EventID FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND RequestID=@key;");
 if(clash.recordset.length)return fail('Carryover request identity already belongs to another operation');
 const sourceBefore=await readUnifiedEmployeeExpenseDraftBalance(tx,source),destinationBefore=await readUnifiedEmployeeExpenseDraftBalance(tx,dest);
 if(sourceBefore!==cents(p.expectedSourceBalance)||destinationBefore!==cents(p.expectedDestinationBalance))return fail('Carryover balance preview changed');
 const from=await readUnifiedEmployeeExpenseDraftSources(tx,source,p.userId,new Map());
 const to=await readUnifiedEmployeeExpenseDraftSources(tx,dest,p.userId,new Map());
 if(planUnifiedEmployeeExpense({scope:dest,balanceBeforeMinor:destinationBefore,amountMinor:1,sources:to}).status==='balance-reconciliation-required')return fail('Carryover destination source capacity is unverified');
 const plan=planUnifiedCarryoverSources({source,destination:dest,sourceBalanceMinor:sourceBefore,destinationBalanceMinor:destinationBefore,amountMinor:amount,sources:from,enableRetailClaimDraft:true});
 const result=await applyEmployeeMonthCarryover(tx,p,true);
 if(result.idempotentReplay)return fail('Legacy carryover replay cannot be retroactively classified');
 const pair=await provePair(tx,p);
 if(result.sourceEntryId!==pair.sourceEntryId||result.destinationEntryId!==pair.destinationEntryId||
    await readUnifiedEmployeeExpenseDraftBalance(tx,source)!==plan.sourceAfterMinor||await readUnifiedEmployeeExpenseDraftBalance(tx,dest)!==plan.destinationAfterMinor)return fail('Canonical carryover balances/identities do not reconcile');
 const outId=await createEvent(tx,source,p,'transfer-out',pair.sourceEntryId,sourceBefore,plan.sourceAfterMinor,plan.status),
       inId=await createEvent(tx,dest,p,'transfer-in',pair.destinationEntryId,destinationBefore,plan.destinationAfterMinor,plan.status);
 let outOrdinal=1,inOrdinal=1,sliceOrdinal=1;
 for(const item of plan.slices){
   const slice=item.slice,parent=await line(tx,source,outId,id(slice.sourceSliceId),slice.amountMinor,'consume',outOrdinal++);
   const r=await bind(tx,dest).input('ledger',sql.Int,pair.destinationEntryId).input('credit',sql.BigInt,amount).input('ordinal',sql.Int,sliceOrdinal++)
    .input('amount',sql.BigInt,slice.amountMinor).input('center',sql.NVarChar(32),slice.costCenter).input('originId',sql.Int,slice.originCreditEntryId)
    .input('originBranch',sql.Int,slice.originScope?.branchId??null).input('originMonth',sql.Char(7),slice.originScope?.payrollMonth??null)
    .input('parent',sql.BigInt,parent).input('actor',sql.Int,p.userId).query(`
    INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
       OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ParentTransferLineID,ActorUserID) OUTPUT INSERTED.SourceSliceID
    VALUES(@tenant,@branch,@emp,@month,@ledger,@credit,@ordinal,@amount,N'carryover',@center,@originId,@originBranch,@originMonth,@parent,@actor);`);
   const destId=id(r.recordset[0]?.SourceSliceID);
   await line(tx,dest,inId,destId,slice.amountMinor,'introduce',inOrdinal++);
   if(item.debtAbsorbedMinor>0)await line(tx,dest,inId,destId,item.debtAbsorbedMinor,'reduce',inOrdinal++);
 }
 await checkTotal(tx,source,outId,'consume',amount);await checkTotal(tx,dest,inId,'introduce',amount);
 if(plan.slices.some(s=>s.slice.costCenter==='retail-product')){
   // The actual product claims now derive the same immutable generic-pair
   // sub-slices. Independently verify both months before committing either.
   await readUnifiedEmployeeExpenseDraftSources(tx,source,p.userId,new Map());
   await readUnifiedEmployeeExpenseDraftSources(tx,dest,p.userId,new Map());
 }
 return{...pair,amount:p.amount,idempotentReplay:false};
}

type ReverseInput={tenantId:string;userId:number;empId:number;branchId:number;sourceMonth:string;destinationMonth:string;groupId:string;requestId:string;reason:string};
const reverseIntent=(p:ReverseInput)=>JSON.stringify(['unified-employee-carryover-reverse-v1',p.tenantId.toLowerCase(),p.userId,p.empId,p.branchId,p.sourceMonth,p.destinationMonth,p.groupId.toLowerCase(),p.requestId.toLowerCase(),p.reason.trim()]);
async function proveCompensatingPair(tx:Transaction,s:EmployeeExpenseScope,d:EmployeeExpenseScope,group:string,amount:number){
 const r=await bind(tx,s).input('dest',sql.Char(7),d.payrollMonth).input('ref',sql.NVarChar(80),'MonthCarryover:'+group.toLowerCase()+':reverse').input('amount',sql.BigInt,amount).query(`
  IF (SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry WITH(UPDLOCK,HOLDLOCK) WHERE RefType=@ref AND EmpID=@emp AND BranchID=@branch)<>2 THROW 51532,'Carryover reversal pair identity ambiguous',1;
  SELECT TOP(3) l.ID,l.EntryDirection,l.PayrollMonth FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
  WHERE l.EmpID=@emp AND l.BranchID=@branch AND l.RefType=@ref AND l.EntryReason=N'settlement' AND l.Amount*100=@amount AND l.IsVoided=0
   AND l.CashMoveID IS NULL AND l.AttendanceID IS NULL AND l.RefID IS NULL AND
    ((l.EntryDirection=N'credit' AND l.PayrollMonth=@month AND l.EntryDate=EOMONTH(CONVERT(date,@month+N'-01')))
     OR(l.EntryDirection=N'debit' AND l.PayrollMonth=@dest AND l.EntryDate=CONVERT(date,@dest+N'-01')));`);
 const credit=r.recordset.find(x=>x.EntryDirection==='credit'),debit=r.recordset.find(x=>x.EntryDirection==='debit');
 if(r.recordset.length!==2||!credit||!debit)return fail('Carryover lacks exact compensating ledger pair');
 return{sourceEntryId:id(credit.ID),destinationEntryId:id(debit.ID)};
}
async function reverseEvent(tx:Transaction,s:EmployeeExpenseScope,p:ReverseInput,kind:'transfer-out-reversal'|'transfer-in-reversal',ledgerId:number,originalEvent:number,before:number,after:number,amount:number,status:string){
 const r=await bind(tx,s).input('request',sql.UniqueIdentifier,requestId(p.requestId,kind==='transfer-out-reversal'?'transfer-out':'transfer-in'))
  .input('hash',sql.VarBinary(32),hash(reverseIntent(p))).input('kind',sql.NVarChar(32),kind).input('ledger',sql.Int,ledgerId).input('original',sql.BigInt,originalEvent)
  .input('amount',sql.BigInt,amount).input('before',sql.BigInt,before).input('after',sql.BigInt,after).input('state',sql.NVarChar(40),status)
  .input('actor',sql.Int,p.userId).input('group',sql.UniqueIdentifier,p.groupId).query(`
  INSERT dbo.EmployeeExpenseAllocationEvent(TenantID,BranchID,EmpID,PayrollMonth,RequestID,IntentHash,Kind,LedgerEntryID,CashMoveID,AmountMinor,
    BalanceBeforeMinor,BalanceAfterMinor,SourceStatus,ActorUserID,TransferGroupID,OriginalEventID) OUTPUT INSERTED.EventID
  VALUES(@tenant,@branch,@emp,@month,@request,@hash,@kind,@ledger,NULL,@amount,@before,@after,@state,@actor,@group,@original);`);
 return id(r.recordset[0]?.EventID);
}
async function linkedLine(tx:Transaction,s:EmployeeExpenseScope,eventId:number,sourceId:number,amount:number,kind:'restore'|'reduce',ordinal:number,original:number){
 await bind(tx,s).input('event',sql.BigInt,eventId).input('source',sql.BigInt,sourceId).input('amount',sql.BigInt,amount).input('kind',sql.NVarChar(32),kind)
  .input('ordinal',sql.Int,ordinal).input('original',sql.BigInt,original).query(`
   INSERT dbo.EmployeeExpenseAllocationLine(EventID,TenantID,BranchID,EmpID,PayrollMonth,SourceSliceID,Ordinal,AmountMinor,LineKind,OriginalLineID)
   VALUES(@event,@tenant,@branch,@emp,@month,@source,@ordinal,@amount,@kind,@original);`);
}
async function linesFor(tx:Transaction,s:EmployeeExpenseScope,event:number,kind:string,amount:number){
 const r=await bind(tx,s).input('event',sql.BigInt,event).input('kind',sql.NVarChar(32),kind).query(`
  SELECT AllocationLineID,SourceSliceID,AmountMinor,OriginalLineID FROM dbo.EmployeeExpenseAllocationLine WITH(UPDLOCK,HOLDLOCK)
  WHERE EventID=@event AND TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND LineKind=@kind ORDER BY Ordinal;`);
 if(r.recordset.reduce((n,x)=>n+id(x.AmountMinor),0)!==amount||r.recordset.some(x=>!id(x.SourceSliceID)))return fail('Carryover reversal source evidence mismatch');
 return r.recordset;
}

/** Compensation of the existing generic pair only. Refuse a consumed or
 * debt-absorbed destination slice even if unrelated money would make the
 * total balance appear sufficient; no silent clawback or fabricated source.
 * Not a runtime caller; signed transaction/legacy writer coordination gated.
 */
export async function executeUnifiedCarryoverReversalDraft(tx:Transaction,p:ReverseInput,authorize:()=>Promise<void>){
 if(!uuid(p.tenantId)||!uuid(p.groupId)||!uuid(p.requestId)||p.groupId.toLowerCase()===p.requestId.toLowerCase()||!Number.isSafeInteger(p.userId)||p.userId<=0||
    !Number.isSafeInteger(p.empId)||p.empId<=0||!Number.isSafeInteger(p.branchId)||p.branchId<=0||!/^\d{4}-(0[1-9]|1[0-2])$/.test(p.sourceMonth)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(p.destinationMonth)||
    p.sourceMonth<'2026-12'||p.destinationMonth<=p.sourceMonth||typeof p.reason!=='string'||p.reason.trim().length<3||p.reason.trim().length>200)return fail('Invalid carryover reversal command');
 await authorize();
 const source:EmployeeExpenseScope={tenantId:p.tenantId,branchId:p.branchId,employeeId:p.empId,payrollMonth:p.sourceMonth},dest={...source,payrollMonth:p.destinationMonth};
 await bind(tx,source).input('key',sql.UniqueIdentifier,p.requestId).query(`
   IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51533,'Carryover reversal requires existing transaction',1;
   DECLARE @result int,@resource nvarchar(255)=N'EmployeeExpenseRequest:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+LOWER(CONVERT(nvarchar(36),@key));
   EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
   IF @result<0 THROW 51534,'Carryover reversal request lock unavailable',1;`);
 await lockUnifiedExpenseCreditScope(tx,source);await lockUnifiedExpenseCreditScope(tx,dest);
 const ev=await bind(tx,source).input('group',sql.UniqueIdentifier,p.groupId).query(`
  SELECT TOP(5) EventID,Kind,RequestID,IntentHash,LedgerEntryID,AmountMinor,PayrollMonth,EmpID,BranchID,ActorUserID,OriginalEventID,BalanceBeforeMinor,SourceStatus
  FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND TransferGroupID=@group ORDER BY EventID;`);
 const out=ev.recordset.find(x=>x.Kind==='transfer-out'),incoming=ev.recordset.find(x=>x.Kind==='transfer-in');
 if(!out||!incoming||!([2,4].includes(ev.recordset.length))||out.PayrollMonth!==p.sourceMonth||incoming.PayrollMonth!==p.destinationMonth||
   ev.recordset.some(x=>id(x.EmpID)!==p.empId||id(x.BranchID)!==p.branchId)||id(out.AmountMinor)!==id(incoming.AmountMinor))return fail('Original carryover proof missing or ambiguous');
 const amount=id(out.AmountMinor),original:MonthCarryoverCommand={tenantId:p.tenantId,empId:p.empId,branchId:p.branchId,userId:id(out.ActorUserID),sourceMonth:p.sourceMonth,destinationMonth:p.destinationMonth,
   amount:amount/100,expectedSourceBalance:exact(out.BalanceBeforeMinor,true)/100,expectedDestinationBalance:exact(incoming.BalanceBeforeMinor,true)/100,requestKey:p.groupId};
 if(!Buffer.isBuffer(out.IntentHash)||!out.IntentHash.equals(hash(intent(original)))||!Buffer.isBuffer(incoming.IntentHash)||!incoming.IntentHash.equals(hash(intent(original))))return fail('Original carryover intent mismatch');
 const pair=await provePair(tx,original);
 if(pair.sourceEntryId!==id(out.LedgerEntryID)||pair.destinationEntryId!==id(incoming.LedgerEntryID))return fail('Original pair changed');
 const fromLines=await linesFor(tx,source,id(out.EventID),'consume',amount),toLines=await linesFor(tx,dest,id(incoming.EventID),'introduce',amount);
 if(ev.recordset.length===4){
  const undoOut=ev.recordset.find(x=>x.Kind==='transfer-out-reversal'),undoIn=ev.recordset.find(x=>x.Kind==='transfer-in-reversal');
  if(!undoOut||!undoIn||id(undoOut.AmountMinor)!==amount||id(undoIn.AmountMinor)!==amount||id(undoOut.OriginalEventID)!==id(out.EventID)||id(undoIn.OriginalEventID)!==id(incoming.EventID)||
     [undoOut,undoIn].some(x=>id(x.ActorUserID)!==p.userId||!Buffer.isBuffer(x.IntentHash)||!x.IntentHash.equals(hash(reverseIntent(p)))))return fail('Conflicting carryover reversal replay');
  const reversed=await proveCompensatingPair(tx,source,dest,p.groupId,amount);
  if(reversed.sourceEntryId!==id(undoOut.LedgerEntryID)||reversed.destinationEntryId!==id(undoIn.LedgerEntryID))return fail('Carryover reversal replay pair mismatch');
  const restores=await linesFor(tx,source,id(undoOut.EventID),'restore',amount),retires=await linesFor(tx,dest,id(undoIn.EventID),'reduce',amount);
  for(const [newLines,oldLines] of [[restores,fromLines],[retires,toLines]]){
   if(newLines.length!==oldLines.length||newLines.some((x,i)=>id(x.OriginalLineID)!==id(oldLines[i].AllocationLineID)||id(x.SourceSliceID)!==id(oldLines[i].SourceSliceID)||id(x.AmountMinor)!==id(oldLines[i].AmountMinor)))
    return fail('Carryover reversal replay source identity changed');
  }
  return{...reversed,idempotentReplay:true};
 }
 const clash=await bind(tx,source).input('key',sql.UniqueIdentifier,p.requestId).query("SELECT TOP(1) EventID FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND RequestID=@key;");
 if(clash.recordset.length)return fail('Carryover reverse request belongs to another operation');
 const sourceBefore=await readUnifiedEmployeeExpenseDraftBalance(tx,source),destBefore=await readUnifiedEmployeeExpenseDraftBalance(tx,dest);
 if(destBefore<amount)return fail('Destination real balance cannot fund exact carryover reversal');
 const from=await readUnifiedEmployeeExpenseDraftSources(tx,source,p.userId,new Map()),to=await readUnifiedEmployeeExpenseDraftSources(tx,dest,p.userId,new Map());
 if(planUnifiedEmployeeExpense({scope:source,balanceBeforeMinor:sourceBefore,amountMinor:1,sources:from}).status==='balance-reconciliation-required'||
    planUnifiedEmployeeExpense({scope:dest,balanceBeforeMinor:destBefore,amountMinor:1,sources:to}).status==='balance-reconciliation-required')return fail('Carryover reversal total/source balance requires review');
 for(const x of toLines){
   const slice=to.find(y=>y.sourceSliceId===id(x.SourceSliceID));
   if(!slice||slice.creditEntryId!==pair.destinationEntryId||slice.originalSliceMinor!==id(x.AmountMinor)||slice.netCapacityMinor!==slice.originalSliceMinor||slice.consumedMinor!==0)
    return fail('Original destination carryover slice already spent or absorbed debt');
 }
 const result=await applyEmployeeMonthCarryoverReversal(tx,{tenantId:p.tenantId,userId:p.userId,empId:p.empId,branchId:p.branchId,reference:'MonthCarryover:'+p.groupId.toLowerCase(),reason:p.reason.trim()},true);
 if(result.idempotentReplay)return fail('Legacy reversal cannot be retroactively classified');
 const reversed=await proveCompensatingPair(tx,source,dest,p.groupId,amount);
 const sourceAfter=await readUnifiedEmployeeExpenseDraftBalance(tx,source),destAfter=await readUnifiedEmployeeExpenseDraftBalance(tx,dest);
 if(sourceAfter!==sourceBefore+amount||destAfter!==destBefore-amount)return fail('Carryover compensating balance delta not exact');
 const outId=await reverseEvent(tx,source,p,'transfer-out-reversal',reversed.sourceEntryId,id(out.EventID),sourceBefore,sourceAfter,amount,String(out.SourceStatus));
 const inId=await reverseEvent(tx,dest,p,'transfer-in-reversal',reversed.destinationEntryId,id(incoming.EventID),destBefore,destAfter,amount,String(incoming.SourceStatus));
 for(const [i,x] of fromLines.entries())await linkedLine(tx,source,outId,id(x.SourceSliceID),id(x.AmountMinor),'restore',i+1,id(x.AllocationLineID));
 for(const [i,x] of toLines.entries())await linkedLine(tx,dest,inId,id(x.SourceSliceID),id(x.AmountMinor),'reduce',i+1,id(x.AllocationLineID));
 await readUnifiedEmployeeExpenseDraftSources(tx,source,p.userId,new Map());await readUnifiedEmployeeExpenseDraftSources(tx,dest,p.userId,new Map());
 return{...reversed,idempotentReplay:false};
}
