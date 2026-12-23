import 'server-only';
import { createHash } from 'node:crypto';
import { getPool,sql } from '@/lib/db';
import type { Transaction } from 'mssql';
import { exactAllocationMap, InvoiceCorrectionError } from './invoiceCorrectionGuard';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row=Record<string,any>;
const fail=(message:string):never=>{throw new InvoiceCorrectionError(message);};
const cent=(n:unknown)=>Math.round(Number(n)*100);
const canonical=(value:unknown)=>JSON.stringify(value);
function lineKey(row:Row) {
  const key=[Number(row.ProID),Number(row.EmpID??0),cent(row.SPrice),Number(row.Qty),cent(row.Dis??0),cent(row.DisVal??0),cent(row.SPriceAfterDis??row.SValue??0),cent(row.Bonus??0)];
  if(key.some(v=>!Number.isFinite(v))||key[0]!<=0||key[3]!<=0)fail('تفاصيل الفاتورة غير مكتملة');
  return key;
}
export function exactReplacementItems(oldRows:Row[],newRows:Row[]):boolean {
  const sort=(rows:Row[])=>rows.map(lineKey).map(canonical).sort();
  return canonical(sort(oldRows))===canonical(sort(newRows));
}
export function validateReplacementEventId(value:unknown):string|undefined {
  if(value==null||value==='')return undefined;
  if(typeof value!=='string'||!UUID.test(value))fail('معرف إعادة تسجيل الفاتورة غير صالح');
  return value as string;
}
type Scope={tenantId:string;branchId:number;correctionEventId:string};
async function readEligibleEvent(scope:Scope,tx?:Transaction):Promise<Row>{
  const req=tx?new sql.Request(tx):(await getPool()).request();
  const r=await req.input('id',sql.UniqueIdentifier,scope.correctionEventId).input('tenant',sql.UniqueIdentifier,scope.tenantId)
    .input('branch',sql.Int,scope.branchId).query(`
      SELECT e.CorrectionEventId,e.InvoiceId,e.BeforeTotal,e.OriginalCashTotal,e.ResultCashTotal,e.OldData,e.Disposition
      FROM dbo.TblInvoiceCorrectionEvent e ${tx?'WITH (UPDLOCK,HOLDLOCK)':''}
      WHERE e.CorrectionEventId=@id AND e.TenantId=@tenant AND e.BranchId=@branch AND e.InvoiceType=N'مبيعات'
        AND e.Disposition IN(N'refund',N'cancel') AND e.ReversalVerified=1 AND e.ResultCashTotal=0
        AND NOT EXISTS(SELECT 1 FROM dbo.TblInvoiceCorrectionReplacement l ${tx?'WITH (UPDLOCK,HOLDLOCK)':''} WHERE l.CorrectionEventId=e.CorrectionEventId)
    `);
  if(r.recordset.length!==1)fail('فاتورة الإلغاء غير متاحة لإعادة التسجيل أو تم ربطها بالفعل');
  const event=r.recordset[0];
  const old=JSON.parse(event.OldData) as Row;
  if(!old.header||!Object.prototype.hasOwnProperty.call(old.header,'ClientID')||!Array.isArray(old.details)||!Array.isArray(old.payments)||!Array.isArray(old.cashMoves))fail('تفاصيل أصل الفاتورة غير مكتملة');
  return {...event,old};
}

/** Branch-authorized UI preview, never a history search or identity inference. */
export async function previewInvoiceReplacement(scope:Scope):Promise<Row>{
  const e=await readEligibleEvent(scope);
  const old=e.old as Row;
  if(e.Disposition!=='refund' || cent(e.OriginalCashTotal)<=0)fail('إعادة التسجيل المطابق للتحصيل متاحة حاليًا للرد المالي المثبت فقط');
  const db=await getPool();
  let customerName:string|null=null,customerPhone:string|null=null;
  if(old.header.ClientID!=null){
    const r=await db.request().input('tenant',sql.UniqueIdentifier,scope.tenantId).input('id',sql.Int,Number(old.header.ClientID))
      .query('SELECT Name,Mobile FROM dbo.TblClient WHERE TenantId=@tenant AND ClientID=@id');
    if(r.recordset.length!==1)fail('حساب العميل لم يعد متاحًا في المنشأة');
    customerName=r.recordset[0].Name;customerPhone=r.recordset[0].Mobile;
  }
  const items:Row[]=[];
  for(const item of old.details){
    const pro=await db.request().input('tenant',sql.UniqueIdentifier,scope.tenantId).input('id',sql.Int,Number(item.ProID))
      .query('SELECT ProName FROM dbo.TblPro WHERE TenantId=@tenant AND ProID=@id');
    if(pro.recordset.length!==1)fail('صنف من الفاتورة الأصلية لم يعد موجودًا');
    items.push({...item,ProName:pro.recordset[0].ProName});
  }
  return {...old.header,customerName,customerPhone,items,paymentAllocations:old.payments,originalInvoiceId:e.InvoiceId};
}

/** Explicit re-entry link, inside the NEW sale transaction; any mismatch rolls back the sale and target/fee effects. */
export async function linkVerifiedInvoiceReplacement(tx:Transaction,args:Scope&{
  newInvoiceId:number;newInvoiceType:string;businessDayId:number;shiftMoveId:number;actorUserId:number;
}):Promise<void>{
  const e=await readEligibleEvent(args,tx),old=e.old as Row;
  if(args.newInvoiceType!=='مبيعات'||Number(e.InvoiceId)===args.newInvoiceId||e.Disposition!=='refund')
    fail('إعادة التسجيل يجب أن تكون فاتورة جديدة لرد مالي مثبت');
  const paid=cent(e.OriginalCashTotal);
  if(paid<=0||cent(e.BeforeTotal)!==paid||old.cashMoves.length!==1||!old.reversalCashMoveId)fail('أصل التحصيل غير مثبت بالكامل');
  const prior=old.cashMoves[0];
  const req=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,args.tenantId).input('branch',sql.Int,args.branchId)
    .input('newId',sql.Int,args.newInvoiceId).input('oldId',sql.Int,Number(e.InvoiceId))
    .input('day',sql.Int,args.businessDayId).input('shift',sql.Int,args.shiftMoveId)
    .input('oldCashId',sql.Int,Number(prior.ID)).input('reverseId',sql.Int,Number(old.reversalCashMoveId));
  const proof=await req().query(`
    SELECT o.ID,r.ID AS ReversalID,o.GrandTolal AS OriginalAmount,o.PaymentMethodID AS OriginalMethod FROM dbo.TblCashMove o WITH (UPDLOCK,HOLDLOCK)
    JOIN dbo.TblCashMove r WITH (UPDLOCK,HOLDLOCK) ON r.ReversalOfCashMoveId=o.ID
    WHERE o.ID=@oldCashId AND r.ID=@reverseId AND o.invID=@oldId AND o.invType=N'مبيعات'
      AND o.BranchID=@branch AND r.BranchID=@branch AND o.IsReversed=1 AND r.IsReversed=0
      AND r.GrandTolal=-o.GrandTolal AND r.PaymentMethodID=o.PaymentMethodID AND r.inOut=o.inOut;
    SELECT h.ClientID,h.GrandTotal,h.SubTotal,h.Dis,h.DisVal,h.TotalBonus FROM dbo.TblinvServHead h WITH (UPDLOCK,HOLDLOCK)
    WHERE h.invID=@newId AND h.invType=N'مبيعات' AND h.BranchID=@branch
      AND h.BusinessDayID=@day AND h.ShiftMoveID=@shift
      AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=@branch AND l.TenantId=@tenant AND l.Status=N'active');
    SELECT ProID,EmpID,SPrice,Qty,Dis,DisVal,SPriceAfterDis,SValue,Bonus FROM dbo.TblinvServDetail
      WHERE invID=@newId AND invType=N'مبيعات';
    SELECT PaymentMethodID,PayValue FROM dbo.TblinvServPayment
      WHERE invID=@newId AND invType=N'مبيعات' AND PayValue>0 AND ShiftMoveID=@shift;
    SELECT ID,PaymentMethodID,GrandTolal FROM dbo.TblCashMove
      WHERE invID=@newId AND invType=N'مبيعات' AND BranchID=@branch AND BusinessDayID=@day AND ShiftMoveID=@shift
        AND inOut=N'in' AND GrandTolal>0 AND ISNULL(IsReversed,0)=0 AND ReversalOfCashMoveId IS NULL;
    SELECT COUNT(*) AS total FROM dbo.TblCashMove WHERE invID=@newId AND invType=N'مبيعات';
  `);
  const sets=proof.recordsets as unknown as Row[][];
  if(sets[0]?.length!==1||sets[1]?.length!==1||sets[4]?.length!==1||Number(sets[5]?.[0]?.total)!==1)
    fail('تعذر إثبات الرد والتحصيل الجديد؛ لا يمكن اعتبار الفاتورة إعادة مطابقة');
  const head=sets[1]![0]!,cash=sets[4]![0]!,original=sets[0]![0]!;
  if(cent(original.OriginalAmount)!==paid || Number(original.OriginalMethod)!==Number(prior.PaymentMethodID))fail('أصل الرد المالي تغير بعد تسجيل الإلغاء');
  if(['SubTotal','Dis','DisVal','TotalBonus'].some(k=>cent(head[k])!==cent(old.header[k])))fail('الخصم أو إجمالي بنود الفاتورة الجديدة غير مطابق');
  if(Number(head.ClientID??0)!==Number(old.header.ClientID??0)||cent(head.GrandTotal)!==paid||cent(cash.GrandTolal)!==paid)
    fail('العميل أو مبلغ الفاتورة أو التحصيل الجديد غير مطابق');
  if(!exactReplacementItems(old.details,sets[2]??[]))fail('خدمات أو أسعار الفاتورة الجديدة غير مطابقة للأصل');
  const allocation=(rows:Row[])=>exactAllocationMap(rows.map(r=>({paymentMethodId:r.PaymentMethodID,amount:r.PayValue})));
  const a=allocation(old.payments),b=allocation(sets[3]??[]);
  if(a.size!==1||b.size!==1||[...a].some(([id,amount])=>b.get(id)!==amount||id!==Number(cash.PaymentMethodID)||amount!==paid))fail('طريقة أو مبلغ الدفع الجديد غير مطابق');
  const fingerprint=createHash('sha256').update(canonical({oldInvoice:e.InvoiceId,newInvoice:args.newInvoiceId,oldCash:prior.ID,reversal:old.reversalCashMoveId,newCash:cash.ID,paid,items:(sets[2]??[]).map(lineKey)})).digest('hex');
  await req().input('event',sql.UniqueIdentifier,args.correctionEventId).input('actor',sql.Int,args.actorUserId)
    .input('paid',sql.Decimal(18,2),paid/100).input('evidence',sql.NVarChar(sql.MAX),JSON.stringify({fingerprint,oldCashId:prior.ID,reversalCashMoveId:old.reversalCashMoveId,newCashMoveId:cash.ID}))
    .query(`INSERT dbo.TblInvoiceCorrectionReplacement(CorrectionEventId,TenantId,BranchId,NewInvoiceId,NewInvoiceType,ActorUserId,ReconciledCashTotal,EvidenceJson)
      VALUES(@event,@tenant,@branch,@newId,N'مبيعات',@actor,@paid,@evidence)`);
}
