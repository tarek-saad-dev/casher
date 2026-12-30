import 'server-only';

import { createHash } from 'crypto';
import type { Transaction } from 'mssql';
import { getPool, sql } from '@/lib/db';

const SOURCE_ID=47302, SOURCE_DOC=511546, OFFSET_ID=47303, OFFSET_DOC=2708194;
const ENTRY_DATE='2026-12-20', MONTH='2026-12';
export type CorrectionScope={tenantId:string;branchId:number;actorId:number};
export type CorrectionApproval={expectedFingerprint:string;partnerReviewFingerprint:string;employeeId:number;deductionLedgerId:number;advanceLedgerId:number;key:string;reason:string};
export class HistoricalCorrectionError extends Error {
  constructor(public status:number, message:string){super(message);}
}
const conflict=()=>new HistoricalCorrectionError(409,'تعذر إثبات التطابق الكامل للحركة المحددة؛ لا تعديل');
const id=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=2147483647;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function configuredApproval(){
  const review=process.env.HISTORICAL_DEDUCTION_47302_PARTNER_REVIEW_SHA256;
  const preview=process.env.HISTORICAL_DEDUCTION_47302_APPROVED_PREVIEW_SHA256;
  const rawExpiry=process.env.HISTORICAL_DEDUCTION_47302_APPROVAL_EXPIRES_AT;
  const expiry=rawExpiry?Date.parse(rawExpiry):NaN;
  const remaining=expiry-Date.now();
  if(process.env.HISTORICAL_DEDUCTION_47302_APPLY_ENABLED!=='true'||!review||!preview||
    !/^[0-9a-f]{64}$/.test(review)||!/^[0-9a-f]{64}$/.test(preview)||
    !Number.isFinite(expiry)||new Date(expiry).toISOString()!==rawExpiry||remaining<=0||remaining>24*60*60*1000)return null;
  return{review,preview,expiry};
}
function requireApprovedWindow(approval:CorrectionApproval){
  const configured=configuredApproval();
  if(!configured||configured.review!==approval.partnerReviewFingerprint||configured.preview!==approval.expectedFingerprint)
    throw new HistoricalCorrectionError(403,'مراجعة الشركاء والمعاينة المعتمدة غير صالحة أو منتهية؛ لا تطبيق');
  return configured;
}

export function parseHistoricalCorrectionApproval(body:Record<string,unknown>,requestKey:string|null):CorrectionApproval{
  if(!requestKey||!uuid.test(requestKey)||typeof body.expectedFingerprint!=='string'||!/^[0-9a-f]{64}$/.test(body.expectedFingerprint)||
    typeof body.partnerReviewFingerprint!=='string'||!/^[0-9a-f]{64}$/.test(body.partnerReviewFingerprint)||
    !id(body.employeeId)||!id(body.deductionLedgerId)||!id(body.advanceLedgerId)||body.deductionLedgerId===body.advanceLedgerId||
    body.confirmation!=='APPLY_47302_DEBIT_35_TO_15'||
    typeof body.reason!=='string'||!body.reason.trim()||body.reason.trim().length>300)throw new HistoricalCorrectionError(400,'موافقة التصحيح وبيانات المعاينة الأصلية مطلوبة');
  return{expectedFingerprint:body.expectedFingerprint,partnerReviewFingerprint:body.partnerReviewFingerprint,employeeId:body.employeeId as number,deductionLedgerId:body.deductionLedgerId as number,
    advanceLedgerId:body.advanceLedgerId as number,key:requestKey.toLowerCase(),reason:body.reason.trim()};
}

type CashRow={
  ID:number; invID:number; EntryDate:string; invTime:string; BranchID:number; BusinessDayID:number; ShiftMoveID:number;
  PaymentMethodID:number; ExpINID:number; GrandTolal:number; invType:string; inOut:string; IsOffset:number;
  MappedEmployeeId:number|null; EditOldAmount:number|null; EditNewAmount:number|null; EditOldCategory:number|null; EditNewCategory:number|null;
  EditOldPayment:number|null; EditNewPayment:number|null; EditActor:number|null; EditAt:string|null; EditHistoryDigest:string|null;
};
type EditEvidence=Pick<CashRow,'EditOldAmount'|'EditNewAmount'|'EditOldCategory'|'EditNewCategory'|'EditOldPayment'|'EditNewPayment'|'EditActor'|'EditAt'>;
type CashSourceRow=Omit<CashRow,keyof EditEvidence>&{SourceEditHistory:string|null};
const emptyEdit:EditEvidence={EditOldAmount:null,EditNewAmount:null,EditOldCategory:null,EditNewCategory:null,
  EditOldPayment:null,EditNewPayment:null,EditActor:null,EditAt:null};
function latestEditEvidence(history:string|null):EditEvidence{
  if(typeof history!=='string'||history.length>65536)throw conflict();
  let value:unknown;
  try{value=JSON.parse(history);}catch{throw conflict();}
  if(!Array.isArray(value)||value.length===0)throw conflict();
  const edit=value[value.length-1];
  if(!edit||typeof edit!=='object'||Array.isArray(edit))throw conflict();
  const changes=edit.changes;
  const pairs=[changes?.grandTotal,changes?.expINID,changes?.paymentMethodId];
  if(pairs.some(pair=>!pair||typeof pair!=='object'||Array.isArray(pair)||
    typeof pair.old!=='number'||typeof pair.new!=='number'||
    !Number.isFinite(pair.old)||!Number.isFinite(pair.new))||
    !id(edit.userId)||typeof edit.editedAt!=='string')throw conflict();
  return{EditOldAmount:pairs[0].old,EditNewAmount:pairs[0].new,EditOldCategory:pairs[1].old,EditNewCategory:pairs[1].new,
    EditOldPayment:pairs[2].old,EditNewPayment:pairs[2].new,EditActor:edit.userId,EditAt:edit.editedAt};
}
type LedgerRow={
  ID:number;BranchID:number;EmpID:number;EntryDate:string;EntryDirection:string;EntryReason:string;Amount:number;
  PayrollMonth:string;RefType:string;RefID:number;CashMoveID:number;IsVoided:boolean;VoidReason:string|null;CreatedByUserID:number|null;
  CreatedAt:string;UpdatedAt:string|null;
};
type EventRow={
  EventID:number;TenantId:string;BranchID:number;EmployeeID:number;DeductionLedgerID:number;AdvanceLedgerID:number;ReplacementLedgerID:number;
  RequestKey:string;ActorID:number;Reason:string;PreviewFingerprint:string;PartnerReviewFingerprint:string;CashFingerprint:string;BeforeBalanceCents:number|string;AfterBalanceCents:number|string;
};

function scoped(tx:Transaction,scope:CorrectionScope){
  return new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
    .input('source',sql.Int,SOURCE_ID).input('offset',sql.Int,OFFSET_ID);
}

async function readCash(tx:Transaction,scope:CorrectionScope,apply:boolean){
  const lock=apply?'WITH (UPDLOCK,HOLDLOCK)':'WITH (HOLDLOCK)';
  const result=await scoped(tx,scope).query<CashSourceRow>(`
    SELECT cm.ID,cm.invID,CONVERT(nvarchar(10),cm.invDate,23) AS EntryDate,cm.invTime,cm.BranchID,
      cm.BusinessDayID,cm.ShiftMoveID,cm.PaymentMethodID,cm.ExpINID,cm.GrandTolal,cm.invType,cm.inOut,
      CASE WHEN cat.ExpINType=N'ايرادات' AND LTRIM(RTRIM(cat.CatName)) COLLATE Latin1_General_100_BIN2=N'معادلة' THEN 1 ELSE 0 END AS IsOffset,
      mapping.MappedEmployeeId,
      CASE WHEN cm.ID=@source THEN CONVERT(nvarchar(max),cm.EditHistory) ELSE NULL END AS SourceEditHistory,
      CASE WHEN cm.ID=@source THEN CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(varbinary(max),cm.EditHistory)),2) ELSE NULL END AS EditHistoryDigest
    FROM dbo.TblCashMove cm ${lock}
    JOIN dbo.TblExpINCat cat ${lock} ON cat.ExpINID=cm.ExpINID AND cat.TenantId=@tenant AND cat.ExpINType=cm.invType
    JOIN dbo.TblPaymentMethods pm ${lock} ON pm.PaymentID=cm.PaymentMethodID AND pm.TenantId=@tenant
    OUTER APPLY(SELECT CASE WHEN COUNT(DISTINCT m.EmpID)=1 THEN MIN(m.EmpID) ELSE NULL END AS MappedEmployeeId
      FROM dbo.TblExpCatEmpMap m ${lock} JOIN dbo.TblEmp e ${lock} ON e.EmpID=m.EmpID AND e.TenantId=@tenant
      WHERE m.ExpINID=cm.ExpINID AND m.TxnKind=N'advance' AND m.IsActive=1) mapping
    WHERE cm.ID IN (@source,@offset) AND cm.BranchID=@branch AND ISNULL(cm.IsReversed,0)=0 AND cm.ReversalOfCashMoveId IS NULL
      AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove r ${lock} WHERE r.ReversalOfCashMoveId=cm.ID)
      AND EXISTS(SELECT 1 FROM dbo.Location loc ${lock} WHERE loc.LegacyBranchId=cm.BranchID AND loc.TenantId=@tenant)
      AND EXISTS(SELECT 1 FROM dbo.TblBranch b ${lock} WHERE b.BranchID=cm.BranchID AND UPPER(b.BranchCode)=N'GLEEM')
    ORDER BY cm.ID;
  `);
  // Legacy last132 copies have compatibility levels below 130. Parse the
  // single locked source history in process; never emit raw notes or history.
  const rows:CashRow[]=result.recordset.map(({SourceEditHistory,EditHistoryDigest,...row})=>({
    ...row,...(row.ID===SOURCE_ID?latestEditEvidence(SourceEditHistory):emptyEdit),EditHistoryDigest,
  }));
  const [out,income]=rows;
  if(rows.length!==2||out.ID!==SOURCE_ID||out.invID!==SOURCE_DOC||income.ID!==OFFSET_ID||income.invID!==OFFSET_DOC||
    out.invType!=='مصروفات'||out.inOut!=='out'||income.invType!=='ايرادات'||income.inOut!=='in'||Number(income.IsOffset)!==1||
    out.EntryDate!==ENTRY_DATE||income.EntryDate!==ENTRY_DATE||Number(out.GrandTolal)!==15||Number(income.GrandTolal)!==15||
    !id(out.BusinessDayID)||!id(out.ShiftMoveID)||!id(out.PaymentMethodID)||!out.invTime?.trim()||
    out.BusinessDayID!==income.BusinessDayID||out.ShiftMoveID!==income.ShiftMoveID||out.PaymentMethodID!==income.PaymentMethodID||out.invTime!==income.invTime||
    !id(out.MappedEmployeeId)||Number(out.EditOldAmount)!==20||Number(out.EditNewAmount)!==15||
    out.EditOldCategory!==out.ExpINID||out.EditNewCategory!==out.ExpINID||out.EditOldPayment!==out.PaymentMethodID||out.EditNewPayment!==out.PaymentMethodID||
    !id(out.EditActor)||!out.EditAt||!Number.isFinite(Date.parse(out.EditAt))||!out.EditHistoryDigest)throw conflict();
  // All fields are allowlisted (no raw names, notes, or edit-history JSON).
  return {out,income,fingerprint:hash(rows)};
}

async function readLedger(tx:Transaction,scope:CorrectionScope,apply:boolean){
  const lock=apply?'WITH (UPDLOCK,HOLDLOCK)':'WITH (HOLDLOCK)';
  const request=scoped(tx,scope);
  const result=await request.query<LedgerRow>(`
    SELECT TOP(4) l.ID,l.BranchID,l.EmpID,CONVERT(nvarchar(10),l.EntryDate,23) AS EntryDate,
      l.EntryDirection,l.EntryReason,l.Amount,l.PayrollMonth,l.RefType,l.RefID,l.CashMoveID,l.IsVoided,l.VoidReason,l.CreatedByUserID,
      CONVERT(nvarchar(33),l.CreatedAt,126) AS CreatedAt,CONVERT(nvarchar(33),l.UpdatedAt,126) AS UpdatedAt
    FROM dbo.TblEmpLedgerEntry l ${lock} JOIN dbo.TblEmp e ${lock} ON e.EmpID=l.EmpID AND e.TenantId=@tenant
    WHERE l.BranchID=@branch AND (l.CashMoveID IN (@source,@offset) OR (l.RefType=N'TblCashMove' AND l.RefID IN (@source,@offset)))
      AND EXISTS(SELECT 1 FROM dbo.Location loc ${lock} WHERE loc.LegacyBranchId=l.BranchID AND loc.TenantId=@tenant)
      AND NOT EXISTS(SELECT 1 FROM dbo.TblEmpLedgerEntry z ${lock}
        WHERE (z.CashMoveID IN (@source,@offset) OR (z.RefType=N'TblCashMove' AND z.RefID IN (@source,@offset)))
        AND (z.BranchID IS NULL OR z.BranchID<>@branch OR NOT EXISTS(SELECT 1 FROM dbo.TblEmp ze WHERE ze.EmpID=z.EmpID AND ze.TenantId=@tenant)))
    ORDER BY l.ID;
  `);
  return result.recordset;
}
function exactLedger(row:LedgerRow,scope:CorrectionScope,employeeId:number){
  return id(row.ID)&&row.BranchID===scope.branchId&&row.EmpID===employeeId&&row.EntryDate===ENTRY_DATE&&
    row.PayrollMonth===MONTH&&row.EntryDirection==='debit'&&row.RefType==='TblCashMove'&&row.RefID===SOURCE_ID&&row.CashMoveID===SOURCE_ID;
}
function beforeProof(rows:LedgerRow[],scope:CorrectionScope,employeeId:number){
  if(rows.length!==2||rows.some(r=>!exactLedger(r,scope,employeeId)||r.IsVoided||r.VoidReason!=null))throw conflict();
  const deduction=rows.find(r=>r.EntryReason==='deduction'&&Number(r.Amount)===20);
  const advance=rows.find(r=>r.EntryReason==='advance'&&Number(r.Amount)===15);
  if(!deduction||!advance||deduction.ID===advance.ID)throw conflict();
  return{deduction,advance};
}
async function employeeMonthSnapshot(tx:Transaction,scope:CorrectionScope,empId:number){
  const result=await scoped(tx,scope).input('emp',sql.Int,empId).input('month',sql.NVarChar(7),MONTH).query(`
    SELECT CAST(ISNULL(SUM(CASE WHEN l.EntryDirection=N'credit' THEN l.Amount ELSE -l.Amount END),0)*100 AS bigint) AS Cents
    FROM dbo.TblEmpLedgerEntry l WITH (HOLDLOCK)
    JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
    WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month AND l.IsVoided=0;
  `);
  const cents=Number(result.recordset[0]?.Cents);
  if(!Number.isSafeInteger(cents))throw conflict();
  // Bind the exact active employee/month composition as well as its net. Equal
  // credit/debit changes can leave the net unchanged while changing partner metrics.
  const snapshot=await scoped(tx,scope).input('emp',sql.Int,empId).input('month',sql.NVarChar(7),MONTH).query(`
    SELECT TOP(5001) l.ID,l.EntryDate,l.EntryDirection,l.EntryReason,l.Amount,l.PayrollMonth,
      l.RefType,l.RefID,l.CashMoveID,l.CreatedByUserID,l.CreatedAt,l.UpdatedAt
    FROM dbo.TblEmpLedgerEntry l WITH (HOLDLOCK)
    JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
    WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month AND l.IsVoided=0
    ORDER BY l.ID;
  `);
  if(snapshot.recordset.length>5000)throw conflict();
  return {cents,fingerprint:hash(snapshot.recordset)};
}
function previewFingerprint(scope:CorrectionScope,cashFingerprint:string,rows:LedgerRow[],balance:{cents:number;fingerprint:string}){
  // Bind to signed tenant/branch, the exact old ledger entries and full local
  // month balance; any intervening mutation invalidates approval.
  return hash({tenant:scope.tenantId.toLowerCase(),branch:scope.branchId,cashFingerprint,
    ledger:rows.map(({VoidReason,...row})=>row),balance});
}
async function eventTableExists(tx:Transaction){
  const result=await new sql.Request(tx).query("SELECT CASE WHEN OBJECT_ID(N'dbo.HistoricalDeduction47302CorrectionEvent',N'U') IS NULL THEN 0 ELSE 1 END AS present");
  return Number(result.recordset[0]?.present)===1;
}
async function readEvent(tx:Transaction,scope:CorrectionScope){
  const result=await scoped(tx,scope).query<EventRow>(`
    SELECT TOP(2) EventID,TenantId,BranchID,EmployeeID,DeductionLedgerID,AdvanceLedgerID,ReplacementLedgerID,
      RequestKey,ActorID,Reason,PreviewFingerprint,PartnerReviewFingerprint,CashFingerprint,BeforeBalanceCents,AfterBalanceCents
    FROM dbo.HistoricalDeduction47302CorrectionEvent WITH (HOLDLOCK)
    WHERE TenantId=@tenant AND BranchID=@branch AND SourceCashMoveID=@source AND OffsetCashMoveID=@offset;
  `);
  if(result.recordset.length>1)throw conflict();
  return result.recordset[0]??null;
}
function verifyCorrectedRows(rows:LedgerRow[],scope:CorrectionScope,event:EventRow,cashFingerprint:string){
  const employeeId=event.EmployeeID;
  if(rows.length!==3||event.CashFingerprint!==cashFingerprint||
    rows.some(r=>!exactLedger(r,scope,employeeId)))throw conflict();
  const voidMarker='HistoricalDeduction47302Correction:'+event.RequestKey.toLowerCase()+':actor='+event.ActorID+':'+event.Reason;
  const beforeDeduction=rows.find(r=>r.ID===event.DeductionLedgerID&&r.IsVoided&&r.EntryReason==='deduction'&&Number(r.Amount)===20&&r.VoidReason===voidMarker);
  const beforeAdvance=rows.find(r=>r.ID===event.AdvanceLedgerID&&r.IsVoided&&r.EntryReason==='advance'&&Number(r.Amount)===15&&r.VoidReason===voidMarker);
  const replacement=rows.find(r=>r.ID===event.ReplacementLedgerID&&!r.IsVoided&&r.EntryReason==='deduction'&&Number(r.Amount)===15&&r.CreatedByUserID===event.ActorID);
  if(!beforeDeduction||!beforeAdvance||!replacement||Number(event.AfterBalanceCents)-Number(event.BeforeBalanceCents)!==2000)throw conflict();
}
const eventResult=(event:EventRow,replayed:boolean)=>({status:'corrected' as const,replayed,eventId:event.EventID,
  replacementLedgerId:event.ReplacementLedgerID,beforeBalanceCents:Number(event.BeforeBalanceCents),afterBalanceCents:Number(event.AfterBalanceCents),
  employeeBalanceIncreaseCents:2000,treasuryOutgoingCents:1500,treasuryIncomingCents:1500});
async function withTransaction<T>(fn:(tx:Transaction)=>Promise<T>):Promise<T>{
  const db=await getPool();const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{const result=await fn(tx);await tx.commit();return result;}
  catch(error){try{await tx.rollback();}catch{/* already rolled back */}throw error;}
}
export async function previewHistoricalDeduction47302(scope:CorrectionScope){
  return withTransaction(async tx=>{
    const cash=await readCash(tx,scope,false);
    const rows=await readLedger(tx,scope,false);
    if(await eventTableExists(tx)){
      const event=await readEvent(tx,scope);
      if(event){verifyCorrectedRows(rows,scope,event,cash.fingerprint);return eventResult(event,true);}
    }
    const employeeId=cash.out.MappedEmployeeId!;
    const {deduction,advance}=beforeProof(rows,scope,employeeId);
    const balance=await employeeMonthSnapshot(tx,scope,employeeId);
    const fingerprint=previewFingerprint(scope,cash.fingerprint,rows,balance);
    return{status:'preview' as const,branchId:scope.branchId,employeeId,deductionLedgerId:deduction.ID,advanceLedgerId:advance.ID,
      sourceCashMoveId:SOURCE_ID,sourceDocumentId:SOURCE_DOC,offsetCashMoveId:OFFSET_ID,offsetDocumentId:OFFSET_DOC,
      payrollMonth:MONTH,entryDate:ENTRY_DATE,provenEdit:{oldAmountCents:2000,newAmountCents:1500},
      originalDebitsCents:[2000,1500],correctedDebitCents:1500,employeeBalanceIncreaseCents:2000,
      beforeBalanceCents:balance.cents,afterBalanceCents:balance.cents+2000,treasuryOutgoingCents:1500,treasuryIncomingCents:1500,
      expectedFingerprint:fingerprint,
      requiresPartnerReview:true,
      applyEnabled:configuredApproval()?.preview===fingerprint};
  });
}

/** This code path must remain disabled until a separately authorized historical APPLY. */
export async function applyHistoricalDeduction47302(scope:CorrectionScope,approval:CorrectionApproval){
  if(process.env.HISTORICAL_DEDUCTION_47302_APPLY_ENABLED!=='true')throw new HistoricalCorrectionError(403,'التصحيح التاريخي غير مفعل؛ المعاينة فقط');
  // Both hashes must be set only after the owner has reviewed this exact before/after
  // employee/month partner report and controlled aggregation, with a short expiry.
  const approved=requireApprovedWindow(approval);
  return withTransaction(async tx=>{
    const lock=await new sql.Request(tx).input('resource',sql.NVarChar(255),'HistoricalDeduction47302:'+scope.tenantId.toLowerCase()).query(`
      DECLARE @result int; EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
      SELECT @result AS result;
    `);
    const lockResult=Number(lock.recordset[0]?.result);if(!Number.isInteger(lockResult)||lockResult<0)throw conflict();
    if(!await eventTableExists(tx))throw new HistoricalCorrectionError(503,'سجل التصحيح المؤرخ غير متاح؛ لا تعديل');
    const cash=await readCash(tx,scope,true);
    const rows=await readLedger(tx,scope,true);
    const prior=await readEvent(tx,scope);
    if(prior){
      if(prior.RequestKey.toLowerCase()!==approval.key||prior.ActorID!==scope.actorId||prior.Reason!==approval.reason||
        prior.PreviewFingerprint!==approval.expectedFingerprint||prior.PartnerReviewFingerprint!==approval.partnerReviewFingerprint||prior.EmployeeID!==approval.employeeId||
        prior.DeductionLedgerID!==approval.deductionLedgerId||prior.AdvanceLedgerID!==approval.advanceLedgerId)throw conflict();
      verifyCorrectedRows(rows,scope,prior,cash.fingerprint);return eventResult(prior,true);
    }
    const employeeId=cash.out.MappedEmployeeId!;
    const {deduction,advance}=beforeProof(rows,scope,employeeId);
    const beforeBalance=await employeeMonthSnapshot(tx,scope,employeeId);
    if(employeeId!==approval.employeeId||deduction.ID!==approval.deductionLedgerId||advance.ID!==approval.advanceLedgerId||
      previewFingerprint(scope,cash.fingerprint,rows,beforeBalance)!==approval.expectedFingerprint)throw conflict();

    if(requireApprovedWindow(approval).expiry!==approved.expiry)throw conflict();
    const marker='HistoricalDeduction47302Correction:'+approval.key+':actor='+scope.actorId+':'+approval.reason;
    const voided=await scoped(tx,scope).input('employee',sql.Int,employeeId)
      .input('deductionId',sql.Int,deduction.ID).input('advanceId',sql.Int,advance.ID).input('marker',sql.NVarChar(500),marker).query(`
      DECLARE @voidedRows TABLE(ID int NOT NULL);
      UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1,VoidReason=@marker,UpdatedAt=SYSDATETIME()
      OUTPUT INSERTED.ID INTO @voidedRows(ID)
      WHERE BranchID=@branch AND EmpID=@employee AND CashMoveID=@source AND RefType=N'TblCashMove' AND RefID=@source
        AND EntryDate='2026-12-20' AND PayrollMonth=N'2026-12' AND EntryDirection=N'debit' AND IsVoided=0
        AND ((ID=@deductionId AND EntryReason=N'deduction' AND Amount=20) OR (ID=@advanceId AND EntryReason=N'advance' AND Amount=15));
      SELECT COUNT(*) AS Changed FROM @voidedRows;
    `);
    if(Number(voided.recordset[0]?.Changed)!==2)throw conflict();
    const inserted=await scoped(tx,scope).input('employee',sql.Int,employeeId).input('actor',sql.Int,scope.actorId)
      .input('note',sql.NVarChar(500),'تصحيح خصم موثق #47302 — '+approval.reason).query(`
      DECLARE @newRows TABLE (ID int);
      INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,
        RefType,RefID,CashMoveID,AttendanceID,Notes,IsVoided,CreatedByUserID,CreatedAt)
      OUTPUT INSERTED.ID INTO @newRows(ID)
      VALUES(@branch,@employee,'2026-12-20',N'debit',N'deduction',15,N'2026-12',N'TblCashMove',@source,@source,NULL,@note,0,@actor,SYSDATETIME());
      SELECT ID FROM @newRows;
    `);
    const replacementId=inserted.recordset[0]?.ID;
    if(!id(replacementId))throw conflict();
    const cashAfter=await readCash(tx,scope,true);
    const rowsAfter=await readLedger(tx,scope,true);
    const afterBalance=await employeeMonthSnapshot(tx,scope,employeeId);
    if(cashAfter.fingerprint!==cash.fingerprint||afterBalance.cents-beforeBalance.cents!==2000)throw conflict();
    if(requireApprovedWindow(approval).expiry!==approved.expiry)throw conflict();
    const eventInsert=await scoped(tx,scope).input('employee',sql.Int,employeeId).input('deductionId',sql.Int,deduction.ID)
      .input('advanceId',sql.Int,advance.ID).input('replacementId',sql.Int,replacementId).input('actor',sql.Int,scope.actorId)
      .input('approvalKey',sql.UniqueIdentifier,approval.key).input('reason',sql.NVarChar(300),approval.reason)
      .input('approvalExpiry',sql.DateTime2,new Date(approved.expiry))
      .input('previewFingerprint',sql.Char(64),approval.expectedFingerprint).input('partnerReviewFingerprint',sql.Char(64),approval.partnerReviewFingerprint).input('cashFingerprint',sql.Char(64),cash.fingerprint)
      .input('sourceEditHash',sql.Char(64),cash.out.EditHistoryDigest).input('editActor',sql.Int,cash.out.EditActor)
      .input('editAt',sql.NVarChar(50),cash.out.EditAt).input('beforeBalance',sql.BigInt,beforeBalance.cents).input('afterBalance',sql.BigInt,afterBalance.cents).query(`
      DECLARE @eventRows TABLE(ID int NOT NULL);
      INSERT dbo.HistoricalDeduction47302CorrectionEvent(TenantId,BranchID,EmployeeID,SourceCashMoveID,SourceDocumentID,
        OffsetCashMoveID,OffsetDocumentID,DeductionLedgerID,AdvanceLedgerID,ReplacementLedgerID,
        RequestKey,ActorID,Reason,PreviewFingerprint,PartnerReviewFingerprint,CashFingerprint,SourceEditHistoryHash,SourceEditActorID,SourceEditAt,
        BeforeBalanceCents,AfterBalanceCents,ApprovalExpiresAt)
      OUTPUT INSERTED.EventID INTO @eventRows(ID)
      VALUES(@tenant,@branch,@employee,@source,511546,@offset,2708194,@deductionId,@advanceId,@replacementId,
        @approvalKey,@actor,@reason,@previewFingerprint,@partnerReviewFingerprint,@cashFingerprint,@sourceEditHash,@editActor,@editAt,@beforeBalance,@afterBalance,@approvalExpiry);
      SELECT COUNT(*) AS Changed FROM @eventRows;
    `);
    if(Number(eventInsert.recordset[0]?.Changed)!==1)throw conflict();
    const event=await readEvent(tx,scope);
    if(!event)throw conflict();
    verifyCorrectedRows(rowsAfter,scope,event,cashAfter.fingerprint);
    if(requireApprovedWindow(approval).expiry!==approved.expiry)throw conflict();
    return eventResult(event,false);
  });
}
