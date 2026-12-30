import 'server-only';
import {createHash} from 'node:crypto';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {executeInterBranchSettlement,voidInterBranchSettlement} from '@/lib/services/employeeLedgerInterBranchSettlementService';
import {lockUnifiedExpenseCreditScope} from './unifiedEmployeeExpenseCreditDraft';
import {readUnifiedEmployeeExpenseDraftBalance,readUnifiedEmployeeExpenseDraftSources} from './unifiedEmployeeExpenseSqlDraft';
import {planUnifiedEmployeeExpense,type EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
import {proveCrossBranchFourLegs} from './unifiedEmployeeCrossBranchSettlementEvidenceDraft';
const fail=(m:string):never=>{throw new Error(m);};
const uuid=(s:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
function exact(v:unknown,signed=false){const n=Number(v);if(v===null||v===undefined||!Number.isSafeInteger(n)||(!signed&&n<0))return fail('Invalid exact branch settlement evidence');return n;}
function id(v:unknown){const n=exact(v);if(n<=0)return fail('Missing branch settlement identity');return n;}
function cents(n:number){const v=Math.round(n*100);if(!Number.isSafeInteger(v)||Math.abs(n*100-v)>1e-6)return fail('Fractional branch settlement amount');return v;}
const hash=(s:string)=>createHash('sha256').update(s,'utf8').digest();
function inKey(key:string){const h=hash('branch-settlement-in-v1:'+key.toLowerCase()).toString('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;}
const bind=(tx:Transaction,s:EmployeeExpenseScope)=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth);
type Command=Parameters<typeof executeInterBranchSettlement>[0]&{tenantId:string;idempotencyKey:string;paymentMethodId:number;};
type Reverse={tenantId:string;empId:number;sourceBranchId:number;destBranchId:number;payrollMonth:string;groupId:string;requestId:string;settlementId:number;userId:number;settlementDate:string;sourceBusinessDayId:number;destBusinessDayId:number;voidReason:string;authorizedBranchIds:number[];cashConfirmed:true};
function fingerprint(p:Command){return JSON.stringify(['unified-cross-branch-cash-settlement-v1',p.tenantId.toLowerCase(),p.empId,p.sourceBranchId,p.destBranchId,p.payrollMonth,p.settlementDate,cents(p.amount),p.paymentMethodId,p.sourceBusinessDayId,p.destBusinessDayId,p.createdByUserId,p.notes?.trim()??'',p.idempotencyKey.toLowerCase()]);}
function reversalFingerprint(p:Reverse){return JSON.stringify(['unified-cross-branch-cash-settlement-reversal-v1',p.tenantId.toLowerCase(),p.empId,p.sourceBranchId,p.destBranchId,p.payrollMonth,p.groupId.toLowerCase(),p.requestId.toLowerCase(),p.settlementId,p.userId,p.settlementDate,p.sourceBusinessDayId,p.destBusinessDayId,p.voidReason.trim()]);}
async function locks(tx:Transaction,source:EmployeeExpenseScope,dest:EmployeeExpenseScope,key:string){
 await bind(tx,source).input('key',sql.UniqueIdentifier,key).query(`
 IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51550,'Branch settlement requires existing transaction',1;
 DECLARE @result int,@resource nvarchar(255)=N'EmployeeExpenseRequest:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+LOWER(CONVERT(nvarchar(36),@key));
 EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
 IF @result<0 THROW 51551,'Branch settlement request lock unavailable',1;`);
 for(const s of [source,dest].sort((a,b)=>a.branchId-b.branchId))await lockUnifiedExpenseCreditScope(tx,s);
}
async function event(tx:Transaction,s:EmployeeExpenseScope,input:{group:string;key:string;fingerprint:string;actor:number;ledgerId:number;cashId:number;kind:'transfer-out'|'transfer-in'|'transfer-out-reversal'|'transfer-in-reversal';amount:number;before:number;after:number;status:string;originalId?:number}){
 const x=await bind(tx,s).input('group',sql.UniqueIdentifier,input.group).input('key',sql.UniqueIdentifier,input.key).input('hash',sql.VarBinary(32),hash(input.fingerprint))
  .input('actor',sql.Int,input.actor).input('ledger',sql.Int,input.ledgerId).input('cash',sql.Int,input.cashId).input('kind',sql.NVarChar(32),input.kind).input('amount',sql.BigInt,input.amount)
  .input('before',sql.BigInt,input.before).input('after',sql.BigInt,input.after).input('state',sql.NVarChar(40),input.status).input('original',sql.BigInt,input.originalId??null).query(`
   INSERT dbo.EmployeeExpenseAllocationEvent(TenantID,BranchID,EmpID,PayrollMonth,RequestID,IntentHash,Kind,LedgerEntryID,CashMoveID,AmountMinor,BalanceBeforeMinor,BalanceAfterMinor,SourceStatus,ActorUserID,TransferGroupID,OriginalEventID)
   OUTPUT INSERTED.EventID VALUES(@tenant,@branch,@emp,@month,@key,@hash,@kind,@ledger,@cash,@amount,@before,@after,@state,@actor,@group,@original);`);
 return id(x.recordset[0]?.EventID);
}
async function line(tx:Transaction,s:EmployeeExpenseScope,eventId:number,sourceId:number,amount:number,ordinal:number,kind:'consume'|'introduce'|'reduce'|'restore'|'retire-absorbed',original?:number){
 const x=await bind(tx,s).input('event',sql.BigInt,eventId).input('source',sql.BigInt,sourceId).input('amount',sql.BigInt,amount).input('ordinal',sql.Int,ordinal)
  .input('kind',sql.NVarChar(32),kind).input('original',sql.BigInt,original??null).query(`
   INSERT dbo.EmployeeExpenseAllocationLine(EventID,TenantID,BranchID,EmpID,PayrollMonth,SourceSliceID,Ordinal,AmountMinor,LineKind,OriginalLineID)
   OUTPUT INSERTED.AllocationLineID VALUES(@event,@tenant,@branch,@emp,@month,@source,@ordinal,@amount,@kind,@original);`);
 return id(x.recordset[0]?.AllocationLineID);
}
async function group(tx:Transaction,s:EmployeeExpenseScope,g:string){
 const q=await bind(tx,s).input('group',sql.UniqueIdentifier,g).query(`
 SELECT TOP(5) EventID,RequestID,Kind,IntentHash,LedgerEntryID,CashMoveID,OriginalEventID,AmountMinor,BranchID,EmpID,PayrollMonth,ActorUserID,SourceStatus
 FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND TransferGroupID=@group ORDER BY EventID;`);
 return q.recordset;
}
async function lines(tx:Transaction,s:EmployeeExpenseScope,eventId:number,kind:string,amount:number){
 const q=await bind(tx,s).input('event',sql.BigInt,eventId).input('kind',sql.NVarChar(32),kind).query(`
 SELECT AllocationLineID,SourceSliceID,AmountMinor,OriginalLineID FROM dbo.EmployeeExpenseAllocationLine WITH(UPDLOCK,HOLDLOCK)
 WHERE EventID=@event AND TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND LineKind=@kind ORDER BY Ordinal;`);
 if(q.recordset.reduce((n,x)=>n+id(x.AmountMinor),0)!==amount||q.recordset.some(x=>!id(x.SourceSliceID)))return fail('Cross-branch source evidence amount mismatch');
 return q.recordset;
}
function assertHeader(p:Command,h:any){
 if(h.IsVoided||h.ReversalOfSettlementID!==null||id(h.CreatedByUserID)!==p.createdByUserId||h.SettlementDate!==p.settlementDate||id(h.PaymentMethodID)!==p.paymentMethodId||
    id(h.SourceBusinessDayID)!==p.sourceBusinessDayId||id(h.DestBusinessDayID)!==p.destBusinessDayId||String(h.Notes??'')!==(p.notes?.trim()??''))return fail('Cross-branch canonical settlement command/header mismatch');
}
/** Uses actual canonical executor with caller-owned serializable TX. No
 * additional cash or ledger legs. Retail crossing branches remains gated
 * until original-branch product claim/payout policy is multi-branch exact. */
export async function executeUnifiedCrossBranchSettlementDraft(tx:Transaction,p:Command,authorize:()=>Promise<void>){
 const amount=cents(p.amount);
 if(!uuid(p.tenantId)||!uuid(p.idempotencyKey)||p.sourceBranchId===p.destBranchId||!Number.isSafeInteger(p.empId)||p.empId<=0||
    !Number.isSafeInteger(p.sourceBranchId)||p.sourceBranchId<=0||!Number.isSafeInteger(p.destBranchId)||p.destBranchId<=0||!Number.isSafeInteger(p.createdByUserId)||p.createdByUserId<=0||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(p.payrollMonth)||p.payrollMonth<'2026-12'||p.settlementDate.slice(0,7)!==p.payrollMonth||amount<=0||p.settlementType!=='cash_transfer'||p.cashConfirmed!==true)return fail('Invalid exact cross-branch settlement command');
 const source:EmployeeExpenseScope={tenantId:p.tenantId,branchId:p.sourceBranchId,employeeId:p.empId,payrollMonth:p.payrollMonth},dest={...source,branchId:p.destBranchId};
 await authorize();await locks(tx,source,dest,p.idempotencyKey);
 const existing=await group(tx,source,p.idempotencyKey),out=existing.find(x=>x.Kind==='transfer-out'),incoming=existing.find(x=>x.Kind==='transfer-in');
 const base={tenantId:p.tenantId,employeeId:p.empId,sourceBranchId:p.sourceBranchId,destBranchId:p.destBranchId,payrollMonth:p.payrollMonth,amountMinor:amount,requestKey:p.idempotencyKey};
 if(existing.length){
  if(existing.length!==2||!out||!incoming||id(out.BranchID)!==source.branchId||id(incoming.BranchID)!==dest.branchId||existing.some(x=>id(x.EmpID)!==p.empId||x.PayrollMonth!==p.payrollMonth||id(x.AmountMinor)!==amount||id(x.ActorUserID)!==p.createdByUserId||!Buffer.isBuffer(x.IntentHash)||!x.IntentHash.equals(hash(fingerprint(p)))))return fail('Cross-branch settlement replay conflicts or was reversed');
  const h=await proveCrossBranchFourLegs(tx,base);assertHeader(p,h);
  if(id(h.SourceCashMoveID)!==id(out.CashMoveID)||id(h.DestCashMoveID)!==id(incoming.CashMoveID)||id(h.SourceLedgerEntryID)!==id(out.LedgerEntryID)||id(h.DestLedgerEntryID)!==id(incoming.LedgerEntryID))return fail('Cross-branch replay evidence identity mismatch');
  await lines(tx,source,id(out.EventID),'consume',amount);await lines(tx,dest,id(incoming.EventID),'introduce',amount);await lines(tx,dest,id(incoming.EventID),'reduce',amount);
  return{settlementId:id(h.SettlementID),idempotentReplay:true};
 }
 const clash=await bind(tx,source).input('key',sql.UniqueIdentifier,p.idempotencyKey).query("SELECT TOP(1) EventID FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND RequestID=@key;");
 if(clash.recordset.length)return fail('Settlement request identity already belongs to another operation');
 const before=await readUnifiedEmployeeExpenseDraftBalance(tx,source),destBefore=await readUnifiedEmployeeExpenseDraftBalance(tx,dest);
 if(before<=0||destBefore>=0||amount>before||amount>-destBefore)return fail('Settlement requires exact opposite positive/negative balances');
 const from=await readUnifiedEmployeeExpenseDraftSources(tx,source,p.createdByUserId,new Map()),to=await readUnifiedEmployeeExpenseDraftSources(tx,dest,p.createdByUserId,new Map());
 const plan=planUnifiedEmployeeExpense({scope:source,balanceBeforeMinor:before,amountMinor:amount,sources:from});
 if(plan.status==='balance-reconciliation-required'||plan.slices.some(x=>x.sourceSliceId===null||x.costCenter==='employee-debt')||
    planUnifiedEmployeeExpense({scope:dest,balanceBeforeMinor:destBefore,amountMinor:1,sources:to}).status==='balance-reconciliation-required')return fail('Cross-branch source capacity requires reconciliation');
 // Selected retail slices remain rooted in the original branch. The entire
 // canonical incoming settlement extinguishes negative destination debt, not
 // a new payable claim. Post-condition independently proves original claim.

 const posted=await executeInterBranchSettlement(p,tx,true);
 if(posted.idempotentReplay)return fail('Legacy cross-branch replay cannot be retroactively classified');
 const h=await proveCrossBranchFourLegs(tx,{...base,settlementId:posted.settlementId});assertHeader(p,h);
 if(id(h.SourceCashMoveID)!==posted.sourceCashMoveId||id(h.DestCashMoveID)!==posted.destCashMoveId||id(h.SourceLedgerEntryID)!==posted.sourceLedgerEntryId||id(h.DestLedgerEntryID)!==posted.destLedgerEntryId)return fail('Canonical four legs identity mismatch');
 const after=await readUnifiedEmployeeExpenseDraftBalance(tx,source),destAfter=await readUnifiedEmployeeExpenseDraftBalance(tx,dest);
 if(after!==before-amount||destAfter!==destBefore+amount)return fail('Canonical cross-branch balance deltas invalid');
 const common={group:p.idempotencyKey,fingerprint:fingerprint(p),actor:p.createdByUserId,amount,status:plan.status};
 const outId=await event(tx,source,{...common,key:p.idempotencyKey,ledgerId:id(h.SourceLedgerEntryID),cashId:id(h.SourceCashMoveID),kind:'transfer-out',before,after});
 const inId=await event(tx,dest,{...common,key:inKey(p.idempotencyKey),ledgerId:id(h.DestLedgerEntryID),cashId:id(h.DestCashMoveID),kind:'transfer-in',before:destBefore,after:destAfter});
 let fromOrdinal=1,toOrdinal=1,sliceOrdinal=1;
 for(const slice of plan.slices){
  const parent=await line(tx,source,outId,id(slice.sourceSliceId),slice.amountMinor,fromOrdinal++,'consume');
  const q=await bind(tx,dest).input('ledger',sql.Int,id(h.DestLedgerEntryID)).input('credit',sql.BigInt,amount).input('ordinal',sql.Int,sliceOrdinal++).input('amount',sql.BigInt,slice.amountMinor)
   .input('center',sql.NVarChar(32),slice.costCenter).input('origin',sql.Int,slice.originCreditEntryId).input('originBranch',sql.Int,slice.originScope?.branchId??null).input('originMonth',sql.Char(7),slice.originScope?.payrollMonth??null)
   .input('parent',sql.BigInt,parent).input('actor',sql.Int,p.createdByUserId).query(`
   INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ParentTransferLineID,ActorUserID)
   OUTPUT INSERTED.SourceSliceID VALUES(@tenant,@branch,@emp,@month,@ledger,@credit,@ordinal,@amount,N'settlement',@center,@origin,@originBranch,@originMonth,@parent,@actor);`);
  const sliceId=id(q.recordset[0]?.SourceSliceID);
  await line(tx,dest,inId,sliceId,slice.amountMinor,toOrdinal++,'introduce');
  await line(tx,dest,inId,sliceId,slice.amountMinor,toOrdinal++,'reduce'); // entire incoming credit extinguishes existing debt, never creates available source
 }
 await lines(tx,source,outId,'consume',amount);await lines(tx,dest,inId,'introduce',amount);await lines(tx,dest,inId,'reduce',amount);
 await readUnifiedEmployeeExpenseDraftSources(tx,source,p.createdByUserId,new Map());await readUnifiedEmployeeExpenseDraftSources(tx,dest,p.createdByUserId,new Map());
 return{settlementId:posted.settlementId,idempotentReplay:false};
}

/** Canonical actual cash return reopens original destination debt. The
 * destination source was already absorbed, so retire its evidence (do not
 * double reduce it); restore the exact original outgoing source slices. */
export async function executeUnifiedCrossBranchSettlementReversalDraft(tx:Transaction,p:Reverse,authorize:()=>Promise<void>){
 if(!uuid(p.tenantId)||!uuid(p.groupId)||!uuid(p.requestId)||p.requestId===p.groupId||p.cashConfirmed!==true||!Number.isSafeInteger(p.userId)||p.userId<=0||
    !Number.isSafeInteger(p.empId)||p.empId<=0||p.sourceBranchId===p.destBranchId||!Number.isSafeInteger(p.settlementId)||p.settlementId<=0||
    !p.authorizedBranchIds.includes(p.sourceBranchId)||!p.authorizedBranchIds.includes(p.destBranchId)||p.payrollMonth<'2026-12'||p.settlementDate.slice(0,7)!==p.payrollMonth||
    typeof p.voidReason!=='string'||p.voidReason.trim().length<3||p.voidReason.trim().length>200)return fail('Invalid confirmed cross-branch reversal');
 await authorize();
 const source:EmployeeExpenseScope={tenantId:p.tenantId,branchId:p.sourceBranchId,employeeId:p.empId,payrollMonth:p.payrollMonth},dest={...source,branchId:p.destBranchId};
 await locks(tx,source,dest,p.requestId);
 const existing=await group(tx,source,p.groupId),out=existing.find(x=>x.Kind==='transfer-out'),incoming=existing.find(x=>x.Kind==='transfer-in');
 if(!out||!incoming||![2,4].includes(existing.length)||id(out.BranchID)!==source.branchId||id(incoming.BranchID)!==dest.branchId||
    existing.some(x=>id(x.EmpID)!==p.empId||x.PayrollMonth!==p.payrollMonth)||id(out.AmountMinor)!==id(incoming.AmountMinor))return fail('Original cross-branch transfer evidence missing');
 const amount=id(out.AmountMinor),base={tenantId:p.tenantId,employeeId:p.empId,payrollMonth:p.payrollMonth,amountMinor:amount};
 const h=await proveCrossBranchFourLegs(tx,{...base,sourceBranchId:p.sourceBranchId,destBranchId:p.destBranchId,settlementId:p.settlementId});
 if(id(h.SourceCashMoveID)!==id(out.CashMoveID)||id(h.DestCashMoveID)!==id(incoming.CashMoveID)||id(h.SourceLedgerEntryID)!==id(out.LedgerEntryID)||id(h.DestLedgerEntryID)!==id(incoming.LedgerEntryID)||String(h.IdempotencyKey).toLowerCase()!==p.groupId.toLowerCase())return fail('Original cross-branch pair changed');
 const original:Command={tenantId:p.tenantId,empId:p.empId,sourceBranchId:p.sourceBranchId,destBranchId:p.destBranchId,payrollMonth:p.payrollMonth,settlementDate:String(h.SettlementDate),amount:amount/100,settlementType:'cash_transfer',cashConfirmed:true,
   paymentMethodId:id(h.PaymentMethodID),sourceBusinessDayId:id(h.SourceBusinessDayID),destBusinessDayId:id(h.DestBusinessDayID),createdByUserId:id(h.CreatedByUserID),notes:h.Notes??null,idempotencyKey:p.groupId};
 if(!Buffer.isBuffer(out.IntentHash)||!out.IntentHash.equals(hash(fingerprint(original)))||!Buffer.isBuffer(incoming.IntentHash)||!incoming.IntentHash.equals(hash(fingerprint(original))))return fail('Original cross-branch settlement intent mismatch');
 const fromLines=await lines(tx,source,id(out.EventID),'consume',amount),toLines=await lines(tx,dest,id(incoming.EventID),'introduce',amount);
 await lines(tx,dest,id(incoming.EventID),'reduce',amount);
 function checkReverseHeader(z:any){
  if(z.IsVoided||id(z.ReversalOfSettlementID)!==p.settlementId||id(z.PaymentMethodID)!==id(h.PaymentMethodID)||z.SettlementDate!==p.settlementDate||
    id(z.SourceBusinessDayID)!==p.destBusinessDayId||id(z.DestBusinessDayID)!==p.sourceBusinessDayId||id(z.CreatedByUserID)!==p.userId||
    String(z.Notes??'')!==`إلغاء تسوية #${p.settlementId}: ${p.voidReason.trim()}`)return fail('Compensating four-leg cash settlement header differs');
 }
 if(existing.length===4){
  const ro=existing.find(x=>x.Kind==='transfer-out-reversal'),ri=existing.find(x=>x.Kind==='transfer-in-reversal');
  if(!ro||!ri||!h.IsVoided||!h.ReversalOfSettlementID||id(ro.OriginalEventID)!==id(out.EventID)||id(ri.OriginalEventID)!==id(incoming.EventID)||
    id(ro.BranchID)!==source.branchId||id(ri.BranchID)!==dest.branchId||[ro,ri].some(x=>id(x.ActorUserID)!==p.userId||id(x.AmountMinor)!==amount||!Buffer.isBuffer(x.IntentHash)||!x.IntentHash.equals(hash(reversalFingerprint(p)))))return fail('Conflicting cross-branch reversal replay');
  const z=await proveCrossBranchFourLegs(tx,{...base,sourceBranchId:p.destBranchId,destBranchId:p.sourceBranchId,settlementId:id(h.ReversalOfSettlementID)});checkReverseHeader(z);
  if(id(z.SourceCashMoveID)!==id(ri.CashMoveID)||id(z.DestCashMoveID)!==id(ro.CashMoveID)||id(z.SourceLedgerEntryID)!==id(ri.LedgerEntryID)||id(z.DestLedgerEntryID)!==id(ro.LedgerEntryID))return fail('Compensating cash/ledger identity replay changed');
  const restores=await lines(tx,source,id(ro.EventID),'restore',amount),retires=await lines(tx,dest,id(ri.EventID),'retire-absorbed',amount);
  for(const [a,b] of [[restores,fromLines],[retires,toLines]])if(a.length!==b.length||a.some((x,i)=>id(x.OriginalLineID)!==id(b[i].AllocationLineID)||id(x.SourceSliceID)!==id(b[i].SourceSliceID)||id(x.AmountMinor)!==id(b[i].AmountMinor)))return fail('Compensating source line identity mismatch');
  return{reversalSettlementId:id(z.SettlementID),idempotentReplay:true};
 }
 if(h.IsVoided||h.ReversalOfSettlementID!==null)return fail('Legacy settlement reversal cannot be retroactively classified');
 const clash=await bind(tx,source).input('key',sql.UniqueIdentifier,p.requestId).query("SELECT TOP(1) EventID FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND RequestID=@key;");
 if(clash.recordset.length)return fail('Cross-branch reversal request belongs to another operation');
 const before=await readUnifiedEmployeeExpenseDraftBalance(tx,source),destBefore=await readUnifiedEmployeeExpenseDraftBalance(tx,dest);
 const to=await readUnifiedEmployeeExpenseDraftSources(tx,dest,p.userId,new Map());
 for(const x of toLines){const s=to.find(y=>y.sourceSliceId===id(x.SourceSliceID));
  if(!s||s.creditEntryId!==id(h.DestLedgerEntryID)||s.originalSliceMinor!==id(x.AmountMinor)||s.netCapacityMinor!==0||s.consumedMinor!==0)return fail('Cross-branch destination slice is not exact absorbed debt');}
 const result=await voidInterBranchSettlement({settlementId:p.settlementId,tenantId:p.tenantId,authorizedBranchIds:p.authorizedBranchIds,cashConfirmed:true,settlementDate:p.settlementDate,
  voidReason:p.voidReason.trim(),voidedByUserId:p.userId,sourceBusinessDayId:p.sourceBusinessDayId,destBusinessDayId:p.destBusinessDayId},tx,true);
 const z=await proveCrossBranchFourLegs(tx,{...base,sourceBranchId:p.destBranchId,destBranchId:p.sourceBranchId,settlementId:result.reversalSettlementId});checkReverseHeader(z);
 const after=await readUnifiedEmployeeExpenseDraftBalance(tx,source),destAfter=await readUnifiedEmployeeExpenseDraftBalance(tx,dest);
 if(after!==before+amount||destAfter!==destBefore-amount)return fail('Cross-branch compensating balance deltas invalid');
 const common={group:p.groupId,fingerprint:reversalFingerprint(p),actor:p.userId,amount};
 const ro=await event(tx,source,{...common,key:p.requestId,ledgerId:id(z.DestLedgerEntryID),cashId:id(z.DestCashMoveID),kind:'transfer-out-reversal',before,after,status:String(out.SourceStatus),originalId:id(out.EventID)});
 const ri=await event(tx,dest,{...common,key:inKey(p.requestId),ledgerId:id(z.SourceLedgerEntryID),cashId:id(z.SourceCashMoveID),kind:'transfer-in-reversal',before:destBefore,after:destAfter,status:String(incoming.SourceStatus),originalId:id(incoming.EventID)});
 for(const [i,x] of fromLines.entries())await line(tx,source,ro,id(x.SourceSliceID),id(x.AmountMinor),i+1,'restore',id(x.AllocationLineID));
 for(const [i,x] of toLines.entries())await line(tx,dest,ri,id(x.SourceSliceID),id(x.AmountMinor),i+1,'retire-absorbed',id(x.AllocationLineID));
 await readUnifiedEmployeeExpenseDraftSources(tx,source,p.userId,new Map());await readUnifiedEmployeeExpenseDraftSources(tx,dest,p.userId,new Map());
 return{reversalSettlementId:id(z.SettlementID),idempotentReplay:false};
}
