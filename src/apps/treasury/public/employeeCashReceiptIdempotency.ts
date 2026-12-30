import 'server-only';
import { createHash } from 'node:crypto';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import {CLEARING_METHOD_NAME} from '@/lib/clearingMethod';
import { findRegistryByKey, insertRegistryRow } from '../internal/idempotencyStore';

export class EmployeeCashCommandInputError extends Error {}
export class EmployeeCashCommandConflict extends Error { readonly statusCode = 409; }
const KEY_RE=/^[A-Za-z0-9_-]{8,80}$/;
function normalizedKey(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !KEY_RE.test(raw.trim())) throw new EmployeeCashCommandInputError('مفتاح منع التكرار غير صالح');
  return raw.trim();
}
export function resolveEmployeeCashRequestKey(header: unknown, body: unknown): string | undefined {
  const h=normalizedKey(header), b=normalizedKey(body);
  if(h&&b&&h!==b) throw new EmployeeCashCommandInputError('مفتاح منع التكرار في الطلب غير متطابق');
  return h??b;
}
type Kind='employee_funding'|'employee_tip';
type Input={
 kind:Kind; tenantId:string; branchId:number; businessDayId:number|null; shiftMoveId:number|null;
 date:string; empId:number; methodId:number; userId:number|null; amount:number; extras:readonly unknown[];
 idempotencyKey?:string;
};
type Intent=Input & {key:string;fingerprint:string;amountMinor:number};
const minor=(n:number)=>Math.round(n*100);
export function createEmployeeCashIntent(input:Input):Intent {
 const request=normalizedKey(input.idempotencyKey);
 if(!request)throw new EmployeeCashCommandInputError('حدّث صفحة النظام ثم أعد تسجيل العملية؛ مفتاح منع التكرار مطلوب ولم تُسجّل الحركة');
 const key=`employee-cash:${input.kind}:${request}`; // tenant-scoped registry, branch remains fingerprint-bound
 const amountMinor=minor(input.amount);
 const fingerprint=createHash('sha256').update(JSON.stringify([input.kind,input.tenantId.toLowerCase(),input.branchId,input.businessDayId,
  input.shiftMoveId,input.date,input.empId,input.methodId,input.userId,amountMinor,input.extras])).digest('hex');
 return {...input,key,fingerprint,amountMinor};
}
function previousFromRef(intent:Intent, ref:string|null):number {
 const prefix=intent.key+'|before=';
 if(!ref?.startsWith(prefix))throw new EmployeeCashCommandConflict('تعذر التحقق من الرصيد المسجل للطلب السابق');
 const text=ref.slice(prefix.length);
 if(!/^-?\d+$/.test(text)||!Number.isSafeInteger(Number(text)))throw new EmployeeCashCommandConflict('تعذر التحقق من الرصيد المسجل للطلب السابق');
 return Number(text)/100;
}
/** Real-money receipts cannot use a virtual split/clearing payment method. Lock master data in the cash transaction. */
export async function assertRealEmployeeCashMethod(tx:Transaction,intent:Intent) {
 const result=await new sql.Request(tx).input('method',sql.Int,intent.methodId).input('tenant',sql.UniqueIdentifier,intent.tenantId).input('clearingName',sql.NVarChar(200),CLEARING_METHOD_NAME).query(`
 DECLARE @configured int,@count bigint,@raw decimal(38,8);
 SELECT @count=COUNT_BIG(*),@configured=MAX(TRY_CONVERT(int,Value)),@raw=MAX(TRY_CONVERT(decimal(38,8),Value)) FROM dbo.TblSettingValues WITH(UPDLOCK,HOLDLOCK) WHERE Name=N'SplitClearingMethodID';
 SELECT PaymentID FROM dbo.TblPaymentMethods WITH(UPDLOCK,HOLDLOCK)
 WHERE PaymentID=@method AND TenantId=@tenant AND @count=1 AND @configured>0 AND @raw=@configured AND @configured<>@method
   AND ISNULL(LTRIM(RTRIM(PaymentMethod)),N'')<>N'' AND LTRIM(RTRIM(PaymentMethod))<>@clearingName;
 `);
 if(result.recordset.length!==1)throw new EmployeeCashCommandInputError('طريقة الدفع غير موجودة أو ليست طريقة تحصيل حقيقية');
}
/** Key-range locks on the existing tenant/command unique index; prove a live exact cash/ledger pair. */
export async function findEmployeeCashReplay(tx:Transaction,intent:Intent) {
 const row=await findRegistryByKey(tx,intent.tenantId,intent.key);
 if(!row)return null;
 if(row.Kind!==intent.kind||row.Fingerprint!==intent.fingerprint||row.TransferGroupKey!==null)
  throw new EmployeeCashCommandConflict('مفتاح منع التكرار مستخدم بطلب مختلف');
 const previousBalance=previousFromRef(intent,row.SourceRef);
 const reason=intent.kind==='employee_tip'?'tip':'employee_funding';
 const category=intent.kind==='employee_tip'?'تبس':'تمويل من موظف';
 const proof=await new sql.Request(tx)
 .input('id',sql.Int,row.CashMoveId).input('tenant',sql.UniqueIdentifier,intent.tenantId)
 .input('branch',sql.Int,intent.branchId).input('emp',sql.Int,intent.empId)
 .input('method',sql.Int,intent.methodId).input('amount',sql.Decimal(12,2),intent.amount)
 .input('day',sql.Int,intent.businessDayId).input('shift',sql.Int,intent.shiftMoveId)
 .input('date',sql.Date,intent.date).input('reason',sql.NVarChar(40),reason)
 .input('cat',sql.NVarChar(100),category)
 .query(`
 SELECT TOP(2) c.ID,c.invID,l.ID AS LedgerID FROM dbo.TblCashMove c WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) ON l.CashMoveID=c.ID
 JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
 JOIN dbo.TblExpINCat cat ON cat.ExpINID=c.ExpINID AND cat.TenantId=@tenant
 JOIN dbo.TblPaymentMethods pm ON pm.PaymentID=c.PaymentMethodID AND pm.TenantId=@tenant
 WHERE c.ID=@id AND c.BranchID=@branch AND c.EmpID=@emp AND c.PaymentMethodID=@method
 AND c.GrandTolal=@amount AND c.invDate=@date AND c.inOut=N'in' AND c.invType=N'ايرادات'
 AND (c.BusinessDayID=@day OR (c.BusinessDayID IS NULL AND @day IS NULL))
 AND (c.ShiftMoveID=@shift OR (c.ShiftMoveID IS NULL AND @shift IS NULL))
 AND ISNULL(c.IsReversed,0)=0 AND c.ReversalOfCashMoveId IS NULL
 AND l.BranchID=@branch AND l.EmpID=@emp AND l.Amount=@amount AND l.EntryDate=@date
 AND l.EntryDirection=N'credit' AND l.EntryReason=@reason AND l.IsVoided=0
 AND l.RefType=N'TblCashMove' AND l.RefID=c.ID
 AND cat.CatName=@cat AND cat.ExpINType=N'ايرادات'
 AND (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry other WITH(UPDLOCK,HOLDLOCK) WHERE other.CashMoveID=c.ID AND other.IsVoided=0)=1
 `);
 if(proof.recordset.length!==1)throw new EmployeeCashCommandConflict('الحركة السابقة ملغاة أو غير قابلة للمطابقة مع دفتر الموظف');
 const p=proof.recordset[0];
 return {cashMoveId:Number(p.ID),ledgerEntryId:Number(p.LedgerID),invID:Number(p.invID),previousBalance,newBalance:(minor(previousBalance)+intent.amountMinor)/100};
}
/** Registered in the exact same transaction as cash and ledger credit. Never commit an unregistered pair. */
export async function registerEmployeeCashReceipt(tx:Transaction,intent:Intent,cashMoveId:number,previousBalance:number) {
 const before=minor(previousBalance);
 if(!Number.isSafeInteger(before))throw new EmployeeCashCommandInputError('رصيد الموظف غير صالح');
 await insertRegistryRow(tx,{tenantId:intent.tenantId,idempotencyKey:intent.key,fingerprint:intent.fingerprint,kind:intent.kind,
  cashMoveId,sourceRef:intent.key+'|before='+before});
}
