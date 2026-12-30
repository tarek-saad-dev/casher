import 'server-only';
import { UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE } from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';
import {productTargetReaderScope} from '@/lib/sales/productTargetReleasePolicy';
import {productTargetHistoryPresent} from '@/lib/sales/productTargetReleaseServer';
import type {Transaction} from 'mssql';
import {getPool,sql} from '@/lib/db';
import {lockProductTargetTransaction,readProductPostingById,minorUnits,positiveId,uuid,ProductTargetLedgerError,type ProductPosting,type ProductTargetScope} from './productTargetLedgerService';
import {isEmployeeLedgerDualWriteEnabled} from '@/lib/employeeLedgerConfig';
import {getEmployeeMonthlyBranchBalance} from '@/lib/services/employeeLedgerService';
import {getCairoCalendarDate} from '@/lib/businessDate';
import {planEmployeeMonthCarryover} from '@/lib/hr/employeeMonthCarryover';
const reject=(message:string):never=>{throw new ProductTargetLedgerError(message);};
export const PRODUCT_CLAIM_REF='ProductTargetClaimRollover';
const req=(tx:Transaction,scope:ProductTargetScope)=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId);
export async function productClaimSchemaAvailable(tx:Transaction,scope?:ProductTargetScope){
 const r=await new sql.Request(tx).query("SELECT CASE WHEN OBJECT_ID(N'dbo.ProductTargetClaimRollover',N'U') IS NOT NULL THEN 1 ELSE 0 END AS present");
 const present=Number(r.recordset[0]?.present)===1;
 if(!present&&process.env.PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED==='true'&&(!scope||productTargetReaderScope(scope)||await productTargetHistoryPresent(new sql.Request(tx),scope)))return reject('Product claim rollover schema unavailable');
 return present;
}
type Move={MoveID:number;TenantID:string;BranchID:number;SellerEmpID:number;CreditPostingID:number;SourceMonth:string;DestinationMonth:string;AmountMinor:number;Kind:'move'|'reverse';OriginalMoveID:number|null;RequestID:string;ActorUserID:number;Reason:string;SourceEntryID:number;DestinationEntryID:number;Proof:number};
const monthValid=(m:unknown):m is string=>typeof m==='string'&&/^20[2-9]\d-(0[1-9]|1[0-2])$/.test(m);
async function readMoves(tx:Transaction,scope:ProductTargetScope,credit:ProductPosting):Promise<Move[]>{
 if(!await productClaimSchemaAvailable(tx,scope))return [];
 const r=await req(tx,scope).input('credit',sql.Int,credit.PostingID).query(`
 SELECT TOP(501) m.*,CASE WHEN s.ID IS NOT NULL AND d.ID IS NOT NULL
  AND (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry z WITH(HOLDLOCK) WHERE z.RefType IN(N'ProductTargetClaimRollover:source',N'ProductTargetClaimRollover:destination') AND z.RefID=m.MoveID)=2 THEN 1 ELSE 0 END AS Proof
 FROM dbo.ProductTargetClaimRollover m WITH(UPDLOCK,HOLDLOCK)
 LEFT JOIN dbo.TblEmpLedgerEntry s WITH(HOLDLOCK) ON s.ID=m.SourceEntryID AND s.EmpID=m.SellerEmpID AND s.BranchID=m.BranchID
  AND s.PayrollMonth=m.SourceMonth AND s.EntryDate=EOMONTH(CONVERT(date,m.SourceMonth+N'-01')) AND s.Amount*100=m.AmountMinor
  AND s.EntryDirection=CASE m.Kind WHEN N'move' THEN N'debit' ELSE N'credit' END
  AND s.EntryReason=N'settlement' AND s.RefType=N'ProductTargetClaimRollover:source' AND s.RefID=m.MoveID AND s.CashMoveID IS NULL AND s.AttendanceID IS NULL AND s.IsVoided=0
 LEFT JOIN dbo.TblEmpLedgerEntry d WITH(HOLDLOCK) ON d.ID=m.DestinationEntryID AND d.EmpID=m.SellerEmpID AND d.BranchID=m.BranchID
  AND d.PayrollMonth=m.DestinationMonth AND d.EntryDate=CONVERT(date,m.DestinationMonth+N'-01') AND d.Amount*100=m.AmountMinor
  AND d.EntryDirection=CASE m.Kind WHEN N'move' THEN N'credit' ELSE N'debit' END
  AND d.EntryReason=N'settlement' AND d.RefType=N'ProductTargetClaimRollover:destination' AND d.RefID=m.MoveID AND d.CashMoveID IS NULL AND d.AttendanceID IS NULL AND d.IsVoided=0
 WHERE m.CreditPostingID=@credit ORDER BY m.MoveID;`);
 if(r.recordset.length>500)return reject('Product claim rollover exceeds bounded proof');
 const moves:Move[]=r.recordset.map((m:any)=>({...m,AmountMinor:minorUnits(m.AmountMinor),RequestID:String(m.RequestID).toLowerCase()}));
 for(const m of moves)if(String(m.TenantID).toLowerCase()!==scope.tenantId.toLowerCase()||m.BranchID!==scope.branchId||m.SellerEmpID!==credit.SellerEmpID||m.CreditPostingID!==credit.PostingID||
  !positiveId(m.MoveID)||!positiveId(m.SourceEntryID)||!positiveId(m.DestinationEntryID)||m.Proof!==1||!monthValid(m.SourceMonth)||!monthValid(m.DestinationMonth)||m.SourceMonth<credit.PayrollMonth||m.DestinationMonth<=m.SourceMonth||!m.AmountMinor)return reject('Unproved product claim rollover');
 return moves;
}
/** The source stays immutable. Return funded and remaining claim by effective month, never an additional earning. */
export async function readProductClaimBalances(tx:Transaction,scope:ProductTargetScope,credit:ProductPosting,includeUnifiedDraft=false){
 if(credit.Kind!=='credit')return reject('Product claim requires original credit');
 const moves=await readMoves(tx,scope,credit),byId=new Map(moves.map(m=>[m.MoveID,m])),reversed=new Set<number>();
 const funded=new Map<string,number>([[credit.PayrollMonth,credit.EarnedMinor]]);
 const add=(month:string,amount:number)=>{const next=(funded.get(month)??0)+amount;if(!Number.isSafeInteger(next))reject('Invalid claim total');funded.set(month,next)};
 for(const m of moves){
  if(m.Kind==='reverse'){
   const old=m.OriginalMoveID===null?undefined:byId.get(m.OriginalMoveID);
   if(!old||old.Kind!=='move'||old.MoveID>=m.MoveID||reversed.has(old.MoveID)||old.AmountMinor!==m.AmountMinor||old.SourceMonth!==m.SourceMonth||old.DestinationMonth!==m.DestinationMonth)return reject('Unproved product claim reversal');
   reversed.add(old.MoveID);
  }else if(m.Kind!=='move'||m.OriginalMoveID!==null)return reject('Unproved product claim operation');
  const n=m.Kind==='move'?m.AmountMinor:-m.AmountMinor;add(m.SourceMonth,-n);add(m.DestinationMonth,n);
  if([...funded.values()].some(v=>v<0))return reject('Product claim rollover exceeds original entitlement');
 }
 const unifiedMoves=includeUnifiedDraft||UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE
  ? await (await import('@/lib/reports/unifiedEmployeeProductClaimMovesDraft')).readUnifiedProductClaimMovementEvidence(tx,scope,credit):[];
 if(moves.length&&unifiedMoves.length)return reject('Legacy and unified product claim movements require reviewed reconciliation');
 const noncashDebtOffsets=new Map<string,number>();
 if(includeUnifiedDraft||UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE){const initial=await (await import('@/lib/reports/unifiedEmployeeInitialCreditDebtDraft')).readProvenInitialProductDebt(tx,scope,credit);if(initial)noncashDebtOffsets.set(credit.PayrollMonth,initial);}
 for(const move of unifiedMoves){
  if(move.reversed)continue;
  if(move.kind==='carryover'){add(move.sourceMonth,-move.amountMinor);add(move.destinationMonth,move.amountMinor);}
  else if(move.sourceBranchId!==scope.branchId||move.destinationBranchId===scope.branchId||move.sourceMonth!==move.destinationMonth||move.amountMinor!==move.debtAbsorbedMinor)return reject('Cross-branch retail settlement must be exact full debt offset');
  if([...funded.values()].some(v=>v<0))return reject('Unified claim movement exceeds original entitlement');
  const debtMonth=move.kind==='cross-branch-debt'?move.sourceMonth:move.destinationMonth;
  const debt=(noncashDebtOffsets.get(debtMonth)??0)+move.debtAbsorbedMinor;
  if(!Number.isSafeInteger(debt))return reject('Invalid unified noncash debt offset');
  noncashDebtOffsets.set(debtMonth,debt);
 }
 const r=await req(tx,scope).input('credit',sql.Int,credit.PostingID).query(`
 SELECT TOP(5001) a.AllocationID,a.TenantID,a.BranchID,a.SellerEmpID,a.PayrollMonth,a.PayoutLedgerEntryID,a.AmountMinor
 FROM dbo.ProductTargetPayoutAllocation a WITH(HOLDLOCK) WHERE a.CreditPostingID=@credit AND a.Kind=N'allocate'
 AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation z WITH(HOLDLOCK) WHERE z.OriginalAllocationID=a.AllocationID AND z.Kind=N'reverse') ORDER BY a.AllocationID;`);
 if(r.recordset.length>5000)return reject('Product claim payout proof exceeds bound');
 const paid=new Map<string,number>(),payouts=new Map<number,Awaited<ReturnType<typeof import('./productTargetPayoutAllocationService').readProductPayoutProof>>>();
 const {readProductPayoutProof}=await import('./productTargetPayoutAllocationService');
 for(const a of r.recordset){
  if(String(a.TenantID).toLowerCase()!==scope.tenantId.toLowerCase()||a.BranchID!==scope.branchId||a.SellerEmpID!==credit.SellerEmpID||!monthValid(a.PayrollMonth))return reject('Product claim allocation scope mismatch');
  let payout=payouts.get(a.PayoutLedgerEntryID);if(!payout){payout=await readProductPayoutProof(tx,scope,a.PayoutLedgerEntryID);payouts.set(a.PayoutLedgerEntryID,payout);}
  const amount=minorUnits(a.AmountMinor);
  if(payout.EmpID!==credit.SellerEmpID||payout.PayrollMonth!==a.PayrollMonth||payout.EntryDate<credit.BusinessDate||amount>payout.AmountMinor)return reject('Product claim allocation proof mismatch');
  const total=await req(tx,scope).input('payout',sql.Int,a.PayoutLedgerEntryID).query(`SELECT COALESCE(SUM(a.AmountMinor),0) AS Total, SUM(CASE WHEN a.TenantID<>@tenant OR a.BranchID<>@branch THEN 1 ELSE 0 END) AS Bad FROM dbo.ProductTargetPayoutAllocation a WITH(HOLDLOCK) WHERE a.PayoutLedgerEntryID=@payout AND a.Kind=N'allocate' AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation z WITH(HOLDLOCK) WHERE z.OriginalAllocationID=a.AllocationID AND z.Kind=N'reverse')`);
  if(Number(total.recordset[0]?.Bad??0)!==0||minorUnits(total.recordset[0]?.Total)>payout.AmountMinor)return reject('Product claim withdrawal overallocated');
  paid.set(a.PayrollMonth,(paid.get(a.PayrollMonth)??0)+amount);
 }
 const remaining=new Map(funded);
 for(const [month,amount] of noncashDebtOffsets){const n=(remaining.get(month)??0)-amount;if(n<0||!Number.isSafeInteger(n))return reject('Unified noncash debt offset exceeds funded month');remaining.set(month,n);}
 for(const [month,amount] of paid){const n=(remaining.get(month)??0)-amount;if(n<0||!Number.isSafeInteger(n))return reject('Product claim allocation exceeds funded month');remaining.set(month,n);}
 const reversal=includeUnifiedDraft||UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE
   ? await (await import('@/lib/reports/unifiedEmployeeProductCreditReversalDraft')).readUnifiedProductCreditReversalDraft(tx,scope,credit):null;
 let reversalDeficitMinor=0;
 if(reversal){
   if(moves.length||unifiedMoves.some(m=>!m.reversed))return reject('Reversed product source retains active transfer evidence');
   reversalDeficitMinor=credit.EarnedMinor-(remaining.get(credit.PayrollMonth)??0);
   for(const month of remaining.keys())remaining.set(month,0);
 }
 return{moves,unifiedMoves,noncashDebtOffsets,funded,paid,remaining,reversal,reversalDeficitMinor,activeMoves:moves.filter(m=>m.Kind==='move'&&!reversed.has(m.MoveID))};
}
export async function assertProductCreditCanReverseAfterRollover(tx:Transaction,scope:ProductTargetScope,creditPostingId:number){
 if(!await productClaimSchemaAvailable(tx,scope))return;
 const credit=await readProductPostingById(tx,scope,creditPostingId);
 if((await readMoves(tx,scope,credit)).some(m=>m.Kind==='move')){
  const claims=await readProductClaimBalances(tx,scope,credit);
  if(claims.activeMoves.length)return reject('Reverse outstanding product claim rollovers before reversing original earning');
 }
}
export async function readProductClaimCreditIds(tx:Transaction,scope:ProductTargetScope,employeeId:number,month:string){
 if(!await productClaimSchemaAvailable(tx,scope))return [];
 const r=await req(tx,scope).input('emp',sql.Int,employeeId).input('month',sql.NVarChar(7),month).query(`
 SELECT DISTINCT TOP(501) CreditPostingID FROM dbo.ProductTargetClaimRollover WITH(HOLDLOCK)
 WHERE TenantID=@tenant AND BranchID=@branch AND SellerEmpID=@emp AND (SourceMonth=@month OR DestinationMonth=@month);`);
 if(r.recordset.length>500)return reject('Product claim proof exceeds bound');
 return r.recordset.map(v=>v.CreditPostingID as number);
}
export type ProductClaimCommand={employeeId:number;creditPostingId:number;sourceMonth:string;destinationMonth:string;amountMinor:number;requestId:string;reason:string;originalMoveId?:number;expectedRemainingMinor?:number;expectedSourceBalance?:number;expectedDestinationBalance?:number};
async function checkMonths(tx:Transaction,months:string[]){
 for(const month of months){
 const r=await new sql.Request(tx).input('y',sql.Int,Number(month.slice(0,4))).input('m',sql.Int,Number(month.slice(5))).query(`
 DECLARE @locked bit=0;
 IF OBJECT_ID(N'dbo.TblPayrollMonth',N'U') IS NOT NULL EXEC sp_executesql N'SELECT @locked=CASE WHEN EXISTS(SELECT 1 FROM dbo.TblPayrollMonth WITH(UPDLOCK,HOLDLOCK) WHERE [Year]=@yy AND [Month]=@mm AND ISNULL([Status],N'''')<>N''open'') THEN 1 ELSE 0 END',N'@yy int,@mm int,@locked bit OUTPUT',@y,@m,@locked OUTPUT;
 SELECT @locked AS Locked;`);
 if(r.recordset[0]?.Locked)return reject('أحد شهور المرتبات مقفول');}
}
export async function applyProductClaimRollover(tx:Transaction,scope:ProductTargetScope,input:ProductClaimCommand){
 await lockProductTargetTransaction(tx,scope,true);
 if(process.env.PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED!=='true'||!isEmployeeLedgerDualWriteEnabled()||!await productClaimSchemaAvailable(tx,scope))return reject('Product claim rollover disabled');
 if(!positiveId(input.employeeId)||!positiveId(input.creditPostingId)||!monthValid(input.sourceMonth)||!monthValid(input.destinationMonth)||input.sourceMonth>=input.destinationMonth||input.sourceMonth>getCairoCalendarDate().slice(0,7)||!uuid(input.requestId)||typeof input.reason!=='string'||input.reason.trim().length<3||input.reason.trim().length>200)return reject('Invalid product claim rollover');
 const amount=minorUnits(input.amountMinor);if(!amount)return reject('Positive product claim required');
 const credit=await readProductPostingById(tx,scope,input.creditPostingId);
 if(credit.SellerEmpID!==input.employeeId||credit.PayrollMonth>input.sourceMonth)return reject('Product claim employee or source period mismatch');
 const claims=await readProductClaimBalances(tx,scope,credit),kind=input.originalMoveId===undefined?'move':'reverse',reason=input.reason.trim(),requestId=input.requestId.toLowerCase();
 const prior=claims.moves.find(m=>m.RequestID===requestId);
 if(prior){if(prior.Kind!==kind||prior.OriginalMoveID!==(input.originalMoveId??null)||prior.SourceMonth!==input.sourceMonth||prior.DestinationMonth!==input.destinationMonth||prior.AmountMinor!==amount||prior.ActorUserID!==scope.actorUserId||prior.Reason!==reason)return reject('Product claim replay conflict');return{success:true,amount:amount/100,idempotentReplay:true,moveId:prior.MoveID,sourceEntryId:prior.SourceEntryID,destinationEntryId:prior.DestinationEntryID};}
 if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE)return reject('Use the unified generic carryover; separate product ledger movements disabled');
 const balances=await req(tx,scope).input('credit',sql.Int,credit.PostingID).query("SELECT COUNT(*) AS reversed FROM dbo.ProductTargetLedgerPosting WITH(UPDLOCK,HOLDLOCK) WHERE OriginalPostingID=@credit AND Kind=N'reversal'");
 if(Number(balances.recordset[0]?.reversed)!==0)return reject('Reversed earning cannot roll');
 if(kind==='reverse'){
   const old=claims.activeMoves.find(m=>m.MoveID===input.originalMoveId);
   if(!old||old.SourceMonth!==input.sourceMonth||old.DestinationMonth!==input.destinationMonth||old.AmountMinor!==amount)return reject('Exact active rollover required');
 }
 const from=kind==='move'?input.sourceMonth:input.destinationMonth,to=kind==='move'?input.destinationMonth:input.sourceMonth;
 if((claims.remaining.get(from)??0)<amount)return reject('Product claim amount exceeds remaining funded month');
 if(input.expectedRemainingMinor!==undefined&&input.expectedRemainingMinor!==(claims.remaining.get(from)??0))return reject('Product claim changed since preview');
 await checkMonths(tx,[input.sourceMonth,input.destinationMonth]);
 const sourceBalance=await getEmployeeMonthlyBranchBalance(input.employeeId,scope.branchId,from,tx),destBalance=await getEmployeeMonthlyBranchBalance(input.employeeId,scope.branchId,to,tx);
 if(Math.round(sourceBalance*100)<amount)return reject('Employee balance cannot fund product claim amount');
 if((input.expectedSourceBalance!==undefined&&input.expectedSourceBalance!==sourceBalance)||(input.expectedDestinationBalance!==undefined&&input.expectedDestinationBalance!==destBalance))return reject('Employee balance changed since preview');
 const dates=planEmployeeMonthCarryover({sourceMonth:input.sourceMonth,destinationMonth:input.destinationMonth,sourceBalance:amount/100,destinationBalance:0,amount:amount/100});
 const result=await req(tx,scope).input('emp',sql.Int,input.employeeId).input('credit',sql.Int,credit.PostingID).input('source',sql.NVarChar(7),input.sourceMonth).input('dest',sql.NVarChar(7),input.destinationMonth)
  .input('sourceDate',sql.Date,dates.sourceDate).input('destDate',sql.Date,dates.destinationDate).input('amount',sql.BigInt,amount).input('kind',sql.NVarChar(10),kind).input('original',sql.Int,input.originalMoveId??null)
  .input('request',sql.UniqueIdentifier,requestId).input('actor',sql.Int,scope.actorUserId).input('reason',sql.NVarChar(200),reason).query(`
 DECLARE @move int=NEXT VALUE FOR dbo.ProductTargetClaimRolloverSeq,@sourceId int,@destId int;
 DECLARE @entries TABLE(ID int,Month nvarchar(7));
 INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID,AttendanceID,Notes,IsVoided,CreatedByUserID,CreatedAt)
 OUTPUT INSERTED.ID,INSERTED.PayrollMonth INTO @entries
 VALUES(@branch,@emp,@sourceDate,CASE @kind WHEN N'move' THEN N'debit' ELSE N'credit' END,N'settlement',@amount/100.0,@source,N'ProductTargetClaimRollover:source',@move,NULL,NULL,N'ترحيل تارجت المنتجات',0,@actor,SYSDATETIME()),
 (@branch,@emp,@destDate,CASE @kind WHEN N'move' THEN N'credit' ELSE N'debit' END,N'settlement',@amount/100.0,@dest,N'ProductTargetClaimRollover:destination',@move,NULL,NULL,N'ترحيل تارجت المنتجات',0,@actor,SYSDATETIME());
 SELECT @sourceId=ID FROM @entries WHERE Month=@source;SELECT @destId=ID FROM @entries WHERE Month=@dest;
 INSERT dbo.ProductTargetClaimRollover(MoveID,TenantID,BranchID,SellerEmpID,CreditPostingID,SourceMonth,DestinationMonth,AmountMinor,Kind,OriginalMoveID,RequestID,ActorUserID,Reason,SourceEntryID,DestinationEntryID)
 VALUES(@move,@tenant,@branch,@emp,@credit,@source,@dest,@amount,@kind,@original,@request,@actor,@reason,@sourceId,@destId);
 SELECT @move AS MoveID,@sourceId AS SourceEntryID,@destId AS DestinationEntryID;`);
 const entry=result.recordset[0],after=await readProductClaimBalances(tx,scope,credit);
 if(!positiveId(entry?.MoveID)||!after.moves.some(m=>m.MoveID===entry.MoveID)||Math.round((await getEmployeeMonthlyBranchBalance(input.employeeId,scope.branchId,from,tx))*100)!==Math.round(sourceBalance*100)-amount||Math.round((await getEmployeeMonthlyBranchBalance(input.employeeId,scope.branchId,to,tx))*100)!==Math.round(destBalance*100)+amount)return reject('Product claim ledger did not reconcile');
 return{success:true,amount:amount/100,idempotentReplay:false,moveId:entry.MoveID,sourceEntryId:entry.SourceEntryID,destinationEntryId:entry.DestinationEntryID};
}
export async function executeProductClaimRollover(scope:ProductTargetScope,input:ProductClaimCommand){
 const pool=await getPool(),tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{const result=await applyProductClaimRollover(tx,scope,input);await tx.commit();return result;}catch(e){try{await tx.rollback();}catch{}throw e;}
}

export async function readProductClaimMovesForMonths(tx:Transaction,scope:ProductTargetScope,employeeId:number,sourceMonth:string,destinationMonth:string){
 const ids=await readProductClaimCreditIds(tx,scope,employeeId,sourceMonth),result:{moveId:number;creditPostingId:number;sourceMonth:string;destinationMonth:string;amountMinor:number;canReverse:boolean}[]=[];
 for(const id of ids){
  const credit=await readProductPostingById(tx,scope,id);if(credit.SellerEmpID!==employeeId)return reject('Product claim employee mismatch');
  const claims=await readProductClaimBalances(tx,scope,credit);
  for(const move of claims.activeMoves.filter(m=>m.SourceMonth===sourceMonth&&m.DestinationMonth===destinationMonth))result.push({moveId:move.MoveID,creditPostingId:id,sourceMonth,destinationMonth,amountMinor:move.AmountMinor,canReverse:(claims.remaining.get(destinationMonth)??0)>=move.AmountMinor});
 }
 return result;
}

/** Verified movement totals for the company report's ordinary settlement exclusion.
 * No payout or earning is added to the result. Missing or inconsistent links
 * fail closed, never subtract unproved arbitrary settlement entries. */
export async function readVerifiedProductClaimSettlementTotals(tx:Transaction,scope:ProductTargetScope,month:string){
 if(!monthValid(month)||!uuid(scope.tenantId)||!positiveId(scope.branchId))return reject('Invalid product settlement scope');
 await req(tx,scope).input('resource',sql.NVarChar(255),'ProductTargetLedger:'+scope.tenantId.toLowerCase()+':'+scope.branchId).query(`IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51473,'Product settlement proof requires transaction',1;
 DECLARE @lock int;EXEC @lock=sys.sp_getapplock @Resource=@resource,@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;IF @lock<0 THROW 51474,'Product settlement proof lock unavailable',1;
 IF (SELECT COUNT(*) FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch)<>1 OR NOT EXISTS(SELECT 1 FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch AND TenantId=@tenant) THROW 51475,'Invalid product settlement branch',1;`);
 const present=await productClaimSchemaAvailable(tx,scope);
 const typed=await req(tx,scope).input('month',sql.NVarChar(7),month).query(`
 SELECT l.EmpID,COUNT(*) AS Entries FROM dbo.TblEmpLedgerEntry l WITH(HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
 WHERE l.BranchID=@branch AND l.PayrollMonth=@month AND l.RefType IN(N'ProductTargetClaimRollover:source',N'ProductTargetClaimRollover:destination') GROUP BY l.EmpID;`);
 const count=new Map<number,number>(typed.recordset.map(r=>[r.EmpID,Number(r.Entries)]));
 if(!present){if(count.size)return reject('Product settlement evidence unavailable');return [];}
 const ids=await req(tx,scope).input('month',sql.NVarChar(7),month).query(`SELECT DISTINCT TOP(501) CreditPostingID FROM dbo.ProductTargetClaimRollover WITH(HOLDLOCK) WHERE TenantID=@tenant AND BranchID=@branch AND (SourceMonth=@month OR DestinationMonth=@month);`);
 if(ids.recordset.length>500)return reject('Product settlement proof exceeds bound');
 const rows=new Map<number,{employeeId:number;productClaimSettlementCredits:number;productClaimSettlementDebits:number;count:number}>();
 for(const id of ids.recordset){
  const credit=await readProductPostingById(tx,scope,id.CreditPostingID),claims=await readProductClaimBalances(tx,scope,credit);
  const row=rows.get(credit.SellerEmpID)??{employeeId:credit.SellerEmpID,productClaimSettlementCredits:0,productClaimSettlementDebits:0,count:0};
  for(const move of claims.moves){
   if(move.SourceMonth!==month&&move.DestinationMonth!==month)continue;
   const isCredit=(move.Kind==='move')===(move.DestinationMonth===month);
   if(isCredit)row.productClaimSettlementCredits+=move.AmountMinor;else row.productClaimSettlementDebits+=move.AmountMinor;
   row.count++;
  }
  rows.set(row.employeeId,row);
 }
 if([...count].some(([id,n])=>rows.get(id)?.count!==n)||[...rows].some(([id,r])=>count.get(id)!==r.count))return reject('Product settlement ledger movement mismatch');
 return [...rows.values()].map(r=>({employeeId:r.employeeId,productClaimSettlementCredits:minorUnits(r.productClaimSettlementCredits)/100,productClaimSettlementDebits:minorUnits(r.productClaimSettlementDebits)/100}));
}
