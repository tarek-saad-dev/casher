import 'server-only';
import type { Transaction } from 'mssql';
import {sql} from '@/lib/db';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
import {initialCreditDebt} from './unifiedEmployeeInitialCreditDebtDraft';
import {lockUnifiedExpenseCreditScope} from './unifiedEmployeeExpenseCreditDraft';
import {readUnifiedEmployeeExpenseDraftBalance} from './unifiedEmployeeExpenseSqlDraft';
import {assertOrdinaryCreditFact,readVersionedOrdinaryCreditEvidence} from './unifiedEmployeeOrdinaryCreditEvidenceDraft';

const fail=(m:string):never=>{throw new Error(m);};
function exact(v:unknown){const n=Number(v);if(v===null||v===undefined||!Number.isSafeInteger(n)||n<0)return fail('Invalid ordinary credit revision amount');return n;}
function id(v:unknown){const n=exact(v);if(!n)return fail('Missing ordinary credit identity');return n;}
type Kind='target'|'hourly_wage';
type Actor={kind:'user';userId:number}|{kind:'payroll-system';userId:null};
type Command<T>={scope:EmployeeExpenseScope;kind:Kind;refId:number;workDate:string;desiredMinor:number;actor:Actor;
 postCanonicalCredit:(tx:Transaction)=>Promise<T>};
const ref=(k:Kind)=>k==='target'?'TblEmpDailyTarget':'TblEmpDailyPayroll';
const bind=(tx:Transaction,s:EmployeeExpenseScope)=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth);
async function currentCredit<T>(tx:Transaction,c:Command<T>){
 const r=await bind(tx,c.scope).input('refType',sql.NVarChar(80),ref(c.kind)).input('ref',sql.Int,c.refId).input('kind',sql.NVarChar(32),c.kind).query(`
  SELECT TOP(2) l.ID,l.Amount*100 Minor,l.EmpID,l.BranchID,l.PayrollMonth,CONVERT(nvarchar(10),l.EntryDate,23) EntryDate,l.EntryDirection,l.CashMoveID,l.AttendanceID
  FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
  WHERE l.RefType=@refType AND l.RefID=@ref AND l.EntryReason=@kind AND l.IsVoided=0;`);
 if(r.recordset.length>1)return fail('Typed credit identity ambiguous');
 if(!r.recordset.length)return null;
 const q=r.recordset[0];
 if(id(q.EmpID)!==c.scope.employeeId||id(q.BranchID)!==c.scope.branchId||q.PayrollMonth!==c.scope.payrollMonth||q.EntryDate!==c.workDate||q.EntryDirection!=='credit'||q.CashMoveID!==null)return fail('Canonical credit moved outside exact source scope');
 return{ledgerId:id(q.ID),minor:id(q.Minor),attendanceId:q.AttendanceID===null?null:id(q.AttendanceID)};
}
async function addLine(tx:Transaction,s:EmployeeExpenseScope,revision:number,ledgerId:number,sourceId:number,amount:number,ordinal:number,kind:'issue'|'reduce'){
 await bind(tx,s).input('revision',sql.BigInt,revision).input('ledger',sql.Int,ledgerId).input('source',sql.BigInt,sourceId).input('amount',sql.BigInt,amount).input('ordinal',sql.Int,ordinal).input('kind',sql.NVarChar(16),kind).query(`
  INSERT dbo.EmployeeExpenseOrdinaryCreditRevisionLine(RevisionID,TenantID,BranchID,EmpID,PayrollMonth,LedgerEntryID,SourceSliceID,Ordinal,AmountMinor,LineKind)
  VALUES(@revision,@tenant,@branch,@emp,@month,@ledger,@source,@ordinal,@amount,@kind);`);
}
/** Exact mutable typed daily target/hourly wage posting, same real credit.
 * Existing source row may update/void/delete; append-only revision lines
 * reduce original issuance even when already consumed, exposing debt rather
 * than inventing more credit. Caller holds actual canonical source transaction.
 */
export async function executeUnifiedOrdinaryCreditRevisionDraft<T>(tx:Transaction,c:Command<T>){
 const date=new Date(c.workDate+'T00:00:00Z');
 if(!['target','hourly_wage'].includes(c.kind)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==c.workDate||!c.workDate.startsWith(c.scope.payrollMonth+'-')||
   c.scope.payrollMonth<'2026-12'||!Number.isSafeInteger(c.refId)||c.refId<=0||!Number.isSafeInteger(c.desiredMinor)||c.desiredMinor<0||
   (c.actor.kind==='user'?!Number.isSafeInteger(c.actor.userId)||c.actor.userId<=0:c.actor.kind!=='payroll-system'||c.actor.userId!==null))
    return fail('Invalid typed ordinary credit command');
 await lockUnifiedExpenseCreditScope(tx,c.scope);
 const fact=await assertOrdinaryCreditFact(tx,c.scope,{kind:c.kind,refId:c.refId,workDate:c.workDate,desiredMinor:c.desiredMinor});
 const old=await currentCredit(tx,c),before=old?.minor??0;
 const prior=old?await readVersionedOrdinaryCreditEvidence(tx,c.scope,old.ledgerId,false):null;
 if(old&&prior&&(prior.activeMinor!==before||prior.refId!==c.refId||prior.kind!==c.kind))return fail('Typed credit differs from prior immutable evidence');
 if(before!==c.desiredMinor&&old&&!prior)return fail('Prior unversioned daily target/wage credit remains unknown; no retrospective capture');
 const balanceBefore=await readUnifiedEmployeeExpenseDraftBalance(tx,c.scope);
 const result=await c.postCanonicalCredit(tx);
 const after=await currentCredit(tx,c),actual=after?.minor??0;
 if(actual!==c.desiredMinor||(old&&after&&old.ledgerId!==after.ledgerId)||(after&&after.attendanceId!==fact.attendanceId))return fail('Canonical credit result differs from exact typed fact');
 const balanceAfter=await readUnifiedEmployeeExpenseDraftBalance(tx,c.scope);
 if(!Number.isSafeInteger(balanceBefore+actual-before)||balanceAfter!==balanceBefore+actual-before)return fail('Canonical credit revision ledger balance delta invalid');
 if(before===actual)return{outcome:prior?'unchanged':'legacy-or-nochange',revisionId:prior?.lastRevisionId??null,result} as const;
 const ledgerId=id(after?.ledgerId??old?.ledgerId),delta=actual-before;
 // After zero, prove canonical target hard-delete or payroll void explicitly;
 // the old ledger id remains documented in the immutable revision.
 if(actual===0){
   const q=await bind(tx,c.scope).input('ledger',sql.Int,ledgerId).query("SELECT TOP(2) ID,IsVoided FROM dbo.TblEmpLedgerEntry WITH(UPDLOCK,HOLDLOCK) WHERE ID=@ledger;");
   if(c.kind==='target'?q.recordset.length!==0:q.recordset.length!==1||!q.recordset[0].IsVoided)return fail('Canonical zero credit delete/void not proved');
 }
 const revision=await bind(tx,c.scope).input('ledger',sql.Int,ledgerId).input('kind',sql.NVarChar(32),c.kind).input('refType',sql.NVarChar(80),ref(c.kind))
   .input('ref',sql.Int,c.refId).input('day',sql.Date,c.workDate).input('version',sql.Int,prior?prior.lastVersion+1:1).input('previous',sql.BigInt,prior?.lastRevisionId??null)
   .input('before',sql.BigInt,before).input('after',sql.BigInt,actual).input('balanceBefore',sql.BigInt,balanceBefore).input('balanceAfter',sql.BigInt,balanceAfter)
   .input('actorKind',sql.NVarChar(24),c.actor.kind).input('actor',sql.Int,c.actor.userId).query(`
   INSERT dbo.EmployeeExpenseOrdinaryCreditRevision(TenantID,BranchID,EmpID,PayrollMonth,LedgerEntryID,RefType,RefID,SourceKind,WorkDate,VersionNumber,PreviousRevisionID,
      BeforeMinor,AfterMinor,BalanceBeforeMinor,BalanceAfterMinor,ActorKind,ActorUserID) OUTPUT INSERTED.RevisionID
   VALUES(@tenant,@branch,@emp,@month,@ledger,@refType,@ref,@kind,@day,@version,@previous,@before,@after,@balanceBefore,@balanceAfter,@actorKind,@actor);`);
 const revisionId=id(revision.recordset[0]?.RevisionID);
 if(delta>0){
   const initial=initialCreditDebt(balanceBefore,balanceAfter,delta);
   const ordinal=prior?Math.max(...[...prior.slices.values()].map(x=>x.ordinal))+1:1;
   const s=await bind(tx,c.scope).input('ledger',sql.Int,ledgerId).input('kind',sql.NVarChar(32),c.kind).input('amount',sql.BigInt,delta)
      .input('ordinal',sql.Int,ordinal).input('actorKind',sql.NVarChar(24),c.actor.kind).input('actor',sql.Int,c.actor.userId)
      .input('before',sql.BigInt,initial.beforeMinor).input('after',sql.BigInt,initial.afterMinor).input('debt',sql.BigInt,initial.debtAbsorbedMinor).query(`
      INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
       OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorKind,ActorUserID,InitialBalanceBeforeMinor,InitialBalanceAfterMinor,InitialDebtAbsorbedMinor) OUTPUT INSERTED.SourceSliceID
      VALUES(@tenant,@branch,@emp,@month,@ledger,@amount,@ordinal,@amount,@kind,N'ordinary-payroll',@ledger,@branch,@month,@actorKind,@actor,@before,@after,@debt);`);
   await addLine(tx,c.scope,revisionId,ledgerId,id(s.recordset[0]?.SourceSliceID),delta,1,'issue');
 }else{
   if(!prior)return fail('Credit reduction has no original issued source');
   let left=-delta,ordinal=1;
   // Reduce newest issued evidence first, even if currently consumed. This
   // cannot create new capacity; any over-consumption remains explicit debt.
   for(const [sourceId,s] of [...prior.slices].sort((a,b)=>b[1].ordinal-a[1].ordinal)){
     const take=Math.min(left,s.originalMinor-s.creditReducedMinor);
     if(take>0){await addLine(tx,c.scope,revisionId,ledgerId,sourceId,take,ordinal++,'reduce');left-=take;}
   }
   if(left!==0)return fail('Credit revision decrease exceeds issued evidence');
 }
 const proof=await readVersionedOrdinaryCreditEvidence(tx,c.scope,ledgerId,true);
 if(!proof||proof.lastRevisionId!==revisionId||proof.activeMinor!==actual)return fail('New ordinary credit revision does not reconcile');
 return{outcome:'posted' as const,revisionId,result};
}
