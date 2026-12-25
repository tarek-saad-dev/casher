import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { lockOperationalWrite } from '@/lib/branch/operationalGates';
import { lockOpenBusinessDay, lockShiftSessionForWrite } from '@/modules/operations/infra/businessDayLock';
import { assertInvoiceOwnershipUnchanged } from '@/lib/sales/transferInvoiceBranch';
import { computeInvoiceItemsTotals } from '@/lib/sales/service-line-totals';
import { resolveSplitPaymentConfig } from '@/lib/clearingMethod';

export class InvoiceCorrectionError extends Error {
  readonly statusCode = 409;
  constructor(message:string, readonly details?:Record<string,unknown>){ super(message); }
}
/** Registry SourceRef that ties an edit's refund / extra-collection cash move to its invoice. */
export const saleDifferenceSourceRef=(invoiceId:number)=>'pos-correction-diff:'+invoiceId;
export type PaymentDifference = { direction:'refund'|'collect'; amount:number; newTotal:number; paymentMethodId:number; shiftMoveId:number };
type Allocation = { paymentMethodId: number; amount: number };
export type CorrectionOwnership = { branchId: number; businessDayId: number | null; shiftMoveId: number | null };
export type CorrectionProof = {
  total: number; paymentMethodId: number; allocations: Allocation[]; cashIds: number[]; registryCashId?: number; legacyCashId?: number; lineKinds?: Record<number,'serv'|'pro'>;
  cashTotal: number; disposition?: 'edit' | 'cancel' | 'refund';
  /** Set when the invoice's own shift is closed but its day is open: the open shift that records the refund. */
  refundShiftMoveId?: number;
  /** Edit of a paid invoice whose total changed: the confirmed refund / extra collection to post. */
  paymentDifference?: PaymentDifference;
  /** Live difference cash moves from earlier edits; a cancel reverses them with the sale. */
  differenceCashIds?: number[];
};
const cents = (n: unknown) => Number.isFinite(Number(n)) ? Math.round(Number(n)*100) : NaN;
const kind=(v:unknown):'serv'|'pro'|null=>{
  const k=String(v??'').trim().toLowerCase();
  return ['serv','service','services'].includes(k)?'serv':['pro','product','products'].includes(k)?'pro':null;
};
const fail = (message: string): never => { throw new InvoiceCorrectionError(message); };

export function exactAllocationMap(input: unknown): Map<number, number> {
  if (!Array.isArray(input)) fail('بيانات الدفع غير صالحة');
  const result = new Map<number, number>();
  for (const raw of input as Array<{paymentMethodId?:unknown;amount?:unknown}>) {
    const id = Number(raw.paymentMethodId), amount = cents(raw.amount);
    if (!Number.isSafeInteger(id) || id<=0 || !Number.isSafeInteger(amount) || amount<=0 || result.has(id))
      fail('طرق الدفع يجب أن تكون فريدة وبمبالغ موجبة ومثبتة');
    if (Math.abs(Number(raw.amount)*100-amount)>1e-6) fail('المبلغ يجب أن يكون بدقة القرش');
    result.set(id, amount);
  }
  return result;
}
export function assertUnchangedPayment(old: Allocation[], next: unknown, total: number, previousTotal: number): void {
  if (cents(total)!==cents(previousTotal)) fail('تغيير قيمة فاتورة محصلة يحتاج إجراء فرق تحصيل أو رد مستقل، ولم يتم تعديلها');
  const a=exactAllocationMap(old), b=exactAllocationMap(next ?? []);
  if(a.size!==b.size || [...a].some(([id,amount])=>b.get(id)!==amount))
    fail('تغيير طرق أو مبالغ التحصيل يحتاج حركة دفع مستقلة، ولم يتم تعديلها');
}

/** Lock the exact original open day/shift and prove signed tenant/branch/type before touching anything. */
export async function proveInvoiceCorrection(tx:Transaction,args:{
  tenantId:string; invoiceId:number; ownership:CorrectionOwnership; action:'edit'|'cancel'; body:Record<string, any>;
  actorUserId?:number;
}):Promise<CorrectionProof> {
  const {tenantId,invoiceId,ownership,action,body}=args;
  if (!ownership.businessDayId || !ownership.shiftMoveId)
    fail('الفاتورة غير مرتبطة بيوم ووردية مثبتين؛ تحتاج مراجعة');
  let refundShiftMoveId:number|undefined;
  try { await lockOperationalWrite(tx,{branchId:ownership.branchId,businessDayId:ownership.businessDayId!,shiftSessionId:ownership.shiftMoveId!,requireShift:true}); }
  catch {
    // Owner rules (2026-12-25): a sale whose shift was closed may still be cancelled or edited while its
    // business day is open; any refund / extra collection is recorded on an open shift of the same branch and
    // day (the actor's own, else the latest open one). Closed days keep the original rule.
    refundShiftMoveId=await lockSameDayRefundShift(tx,ownership,args.actorUserId);
  }
  await assertInvoiceOwnershipUnchanged(tx,invoiceId,ownership);
  const req=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId)
    .input('invoice',sql.Int,invoiceId).input('branch',sql.Int,ownership.branchId)
    .input('day',sql.Int,ownership.businessDayId).input('shift',sql.Int,ownership.shiftMoveId);
  const head=await req().query(`
    SELECT h.GrandTotal,h.PaymentMethodID,h.ClientID
      FROM dbo.TblinvServHead h WITH (UPDLOCK,HOLDLOCK)
      WHERE h.invID=@invoice AND h.invType=N'مبيعات' AND h.BranchID=@branch
        AND h.BusinessDayID=@day AND h.ShiftMoveID=@shift
        AND EXISTS (SELECT 1 FROM dbo.Location l JOIN dbo.Tenant t ON t.TenantId=l.TenantId
          WHERE l.LegacyBranchId=@branch AND l.TenantId=@tenant AND l.Status=N'active' AND t.Status=N'active');
    SELECT COUNT(*) AS collisions FROM dbo.TblinvServHead WHERE invID=@invoice;
  `);
  const headSets=head.recordsets as unknown as any[][];
  if (headSets[0]?.length!==1 || Number(headSets[1]?.[0]?.collisions)!==1)
    fail('تعذر إثبات ملكية الفاتورة أو يوجد رقم فاتورة متعارض؛ تحتاج مراجعة');
  const h=headSets[0]![0];
  const total=Number(h.GrandTotal);
  if (!Number.isFinite(total)||total<0) fail('إجمالي الفاتورة غير مثبت');
  const children=await req().query(`
    SELECT p.PaymentMethodID,p.PayValue,p.ShiftMoveID
    FROM dbo.TblinvServPayment p WITH (UPDLOCK,HOLDLOCK)
    WHERE p.invID=@invoice AND p.invType=N'مبيعات';
    SELECT c.ID,c.PaymentMethodID,c.GrandTolal,c.inOut,c.BranchID,c.BusinessDayID,c.ShiftMoveID
    FROM dbo.TblCashMove c WITH (UPDLOCK,HOLDLOCK)
    WHERE c.invID=@invoice AND c.invType=N'مبيعات';
    DECLARE @blocked bit=0;
    IF OBJECT_ID(N'dbo.TblEmpLedgerEntry',N'U') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblEmpLedgerEntry e JOIN dbo.TblCashMove c ON c.ID=e.CashMoveID
      WHERE c.invID=@id AND c.invType=N''مبيعات'' AND e.IsVoided=0) SET @b=1',N'@id int,@b bit OUTPUT',@invoice,@blocked OUTPUT;
    IF OBJECT_ID(N'dbo.TblEmpBranchWorkDayClose',N'U') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblEmpBranchWorkDayClose p JOIN dbo.TblNewDay d ON d.ID=@d
      WHERE p.BranchID=@br AND p.WorkDate=d.NewDay AND p.State=N''CLOSED'') SET @b=1',N'@d int,@br int,@b bit OUTPUT',@day,@branch,@blocked OUTPUT;
    IF COL_LENGTH(N'dbo.TblCashMove',N'ReversalOfCashMoveId') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblCashMove c WHERE c.invID=@id AND c.invType=N''مبيعات''
        AND (ISNULL(c.IsReversed,0)=1 OR c.ReversalOfCashMoveId IS NOT NULL OR EXISTS(SELECT 1 FROM dbo.TblCashMove r WHERE r.ReversalOfCashMoveId=c.ID))) SET @b=1',N'@id int,@b bit OUTPUT',@invoice,@blocked OUTPUT;
    IF COL_LENGTH(N'dbo.Bookings',N'ConvertedInvID') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.Bookings WHERE ConvertedInvID=@id) SET @b=1',N'@id int,@b bit OUTPUT',@invoice,@blocked OUTPUT;
    IF EXISTS(SELECT 1 FROM dbo.TblLoyaltyPointLedger l WHERE l.SourceInvID=@invoice AND l.SourceInvType IS NULL
      AND (l.ClientID IS NULL OR NOT EXISTS(SELECT 1 FROM dbo.TblinvServHead h WHERE h.invID=@invoice AND h.invType=N'مبيعات' AND h.ClientID=l.ClientID))) SET @blocked=1;
    IF OBJECT_ID(N'dbo.TblBookingCashierHandoff',N'U') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblBookingCashierHandoff WHERE ChargedInvID=@id) SET @b=1',N'@id int,@b bit OUTPUT',@invoice,@blocked OUTPUT;
    SELECT CONVERT(int,@blocked) AS blocked;
  `);
  const childSets=children.recordsets as unknown as any[][];
  if(Number(childSets[2]?.[0]?.blocked)!==0) fail('الفاتورة مرتبطة بحركة موظف أو يوم مرتبات مغلق؛ تحتاج مراجعة');
  const payments=childSets[0]??[], cash=childSets[1]??[];
  const diffRows=(await req().input('diffRef',sql.NVarChar(256),saleDifferenceSourceRef(invoiceId)).query(`
    SELECT c.ID,c.PaymentMethodID,c.GrandTolal,c.BranchID,c.BusinessDayID
    FROM dbo.TreasuryMovementRegistry r JOIN dbo.TblCashMove c WITH (UPDLOCK,HOLDLOCK) ON c.ID=r.CashMoveId
    WHERE r.TenantId=@tenant AND r.SourceRef=@diffRef AND ISNULL(c.IsReversed,0)=0`)).recordset as any[];
  if(diffRows.some((d:any)=>Number(d.BranchID)!==ownership.branchId||Number(d.BusinessDayID)!==ownership.businessDayId))
    fail('حركة فرق تعديل سابقة خارج يوم الفاتورة؛ تحتاج مراجعة');
  const diffTotal=diffRows.reduce((n:number,d:any)=>n+cents(d.GrandTolal),0);
  if(payments.some((p:any)=>Number(p.ShiftMoveID)!==ownership.shiftMoveId || Number(p.PayValue)<0)
    ||cash.some((c:any)=>Number(c.BranchID)!==ownership.branchId || Number(c.BusinessDayID)!==ownership.businessDayId || Number(c.ShiftMoveID)!==ownership.shiftMoveId || c.inOut!=='in'||Number(c.GrandTolal)<=0))
      fail('ملكية أو مبلغ حركة الفاتورة غير متطابق؛ تحتاج مراجعة');
  const allocations:Allocation[]=payments.filter((p:any)=>Number(p.PayValue)>0).map((p:any)=>({paymentMethodId:Number(p.PaymentMethodID),amount:Number(p.PayValue)}));
  const a=exactAllocationMap(allocations);
  // Net collected = the original sale move plus any confirmed refund / extra-collection moves from earlier edits.
  const cashTotal=cash.reduce((n:number,c:any)=>n+cents(c.GrandTolal),0)+diffTotal;
  const paid=[...a.values()].reduce((n,x)=>n+x,0);
  if(cashTotal!==paid) fail('الفاتورة والتحصيل غير متطابقين؛ تحتاج مراجعة');
  if(paid!==0 && (paid!==cents(total)||cash.length!==1))
    fail('الفاتورة جزئية أو لها أكثر من حركة خزنة؛ تحتاج إجراء تصحيح متخصص');
  const split=await resolveSplitPaymentConfig(tx);
  if(a.size>1 || a.has(split.clearingMethodId)) fail('الدفع المختلط يحتاج رابط تسوية مؤكد قبل التصحيح');
  if(a.size===1 && (Number(h.PaymentMethodID)!==allocations[0]!.paymentMethodId || Number(cash[0]?.PaymentMethodID)!==allocations[0]!.paymentMethodId
    || diffRows.some((d:any)=>Number(d.PaymentMethodID)!==allocations[0]!.paymentMethodId)))
    fail('طريقة الدفع في الفاتورة والخزنة غير متطابقة');
  const methodIds=[...a.keys()];
  for (const id of methodIds) {
    const m=await req().input('method',sql.Int,id).query(`SELECT PaymentID FROM dbo.TblPaymentMethods WHERE PaymentID=@method AND TenantId=@tenant`);
    if(m.recordset.length!==1) fail('طريقة دفع خارج المنشأة');
  }
  const lineKinds:Record<number,'serv'|'pro'>={};
  let paymentDifference:PaymentDifference|undefined;
  if(action==='edit'){
    const computed=computeInvoiceItemsTotals((body.items??[]).map((item:any)=>({
      sPrice:item.sPrice,qty:item.qty,discountPercent:item.dis??item.discount,discountValue:item.disVal,bonus:item.bonus,
    })),{discountPercent:body.dis,discountValue:body.disVal});
    if(paid>0 && a.size===1 && cents(computed.grandTotal)!==cents(total)){
      paymentDifference=await provePaymentDifference(tx,{ownership,allocations,body,newTotal:computed.grandTotal,total,
        refundShiftMoveId,actorUserId:args.actorUserId});
    } else assertUnchangedPayment(allocations,body.paymentAllocations,computed.grandTotal,total);
    const client=body.clientId;
    if(client!=null && Number(client)>0){
      const c=await req().input('client',sql.Int,Number(client)).query('SELECT ClientID FROM dbo.TblClient WHERE ClientID=@client AND TenantId=@tenant');
      if(c.recordset.length!==1) fail('العميل خارج المنشأة');
    }
    // Cash collection keeps the original customer linkage; changing customer on paid edit is not a receipt correction.
    if(paid>0 && Number(client??0)!==Number(h.ClientID??0)) fail('لا يمكن تغيير عميل فاتورة محصلة دون تصحيح التحصيل');
    for(const item of body.items??[]){
      const id=Number(item.proId);
      if(!Number.isSafeInteger(id)||id<=0) fail('معرف صنف غير صالح');
      const p=await req().input('pro',sql.Int,id).query(`
        SELECT p.ProID,p.ProType,c.CatType FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID AND c.TenantId=p.TenantId
        WHERE p.ProID=@pro AND p.TenantId=@tenant;
        SELECT DISTINCT ProType FROM dbo.TblinvServDetail WHERE invID=@invoice AND invType=N'مبيعات' AND ProID=@pro
      `);
      const pSets=p.recordsets as unknown as any[][];
      if(pSets[0]?.length!==1) fail('صنف خارج المنشأة');
      const source=pSets[0]![0];
      const recorded=new Set((pSets[1]??[]).map((r:any)=>kind(r.ProType)).filter((v):v is 'serv'|'pro'=>v!==null));
      const catalog=kind(source.ProType), category=kind(source.CatType);
      if(recorded.size>1 || (catalog && category && catalog!==category)) fail('نوع الصنف متعارض ويحتاج مراجعة');
      const prior=[...recorded][0], current=catalog??category;
      if(prior&&current&&prior!==current) fail('نوع الصنف التاريخي لا يطابق الكتالوج الحالي؛ تحتاج مراجعة قبل حركة المخزون');
      const resolved=prior??current;
      if(!resolved) fail('نوع الصنف غير محدد؛ يجب تحديد الخدمة أو المنتج قبل التصحيح');
      lineKinds[id]=resolved;
    }
  } else if(paid>0) {
    if(body.refundConfirmed!==true) fail('أكد رد المبلغ فعليًا بنفس طريقة الدفع قبل إلغاء الفاتورة');
    assertUnchangedPayment(allocations,body.refundAllocations,total,total);
    if (cash.length!==1) fail('رد غير مثبت');
    const registry=await req().input('cashId',sql.Int,Number(cash[0].ID)).query(`
      SELECT TenantId,Kind,CashMoveId,SourceRef FROM dbo.TreasuryMovementRegistry WITH (UPDLOCK,HOLDLOCK)
       WHERE CashMoveId=@cashId OR (TenantId=@tenant AND SourceRef=N'pos-sale:'+CONVERT(nvarchar(20),@invoice))
    `);
    if(registry.recordset.length>1 || (registry.recordset.length===1 &&
      (String(registry.recordset[0].TenantId).toLowerCase()!==tenantId.toLowerCase() || registry.recordset[0].Kind!=='sale' ||
       Number(registry.recordset[0].CashMoveId)!==Number(cash[0].ID)||registry.recordset[0].SourceRef!=='pos-sale:'+invoiceId)))
      fail('سجل التحصيل متعارض؛ يحتاج مراجعة بدون تغيير');
    return {total,paymentMethodId:Number(h.PaymentMethodID),allocations,cashIds:[Number(cash[0].ID)],
      ...(registry.recordset.length ? {registryCashId:Number(cash[0].ID)}:{legacyCashId:Number(cash[0].ID)}),
      cashTotal:cashTotal/100,disposition:'refund',...(refundShiftMoveId?{refundShiftMoveId}:{}),
      ...(diffRows.length?{differenceCashIds:diffRows.map((d:any)=>Number(d.ID))}:{})};
  } else if (cash.length || allocations.length) fail('لا يمكن إلغاء فاتورة لها حركة تحصيل غير مثبتة');
  return {total,paymentMethodId:Number(h.PaymentMethodID),allocations,cashIds:cash.map((c:any)=>Number(c.ID)),cashTotal:cashTotal/100,lineKinds,disposition:action==='edit'?'edit':'cancel',
    ...(paymentDifference?{paymentDifference}:{})};
}

/** Lock the invoice's still-open business day and pick the open shift that records a refund for a sale whose
 * own shift is closed: the actor's open shift on that branch/day, else the latest open shift there. */
async function lockSameDayRefundShift(tx:Transaction,ownership:CorrectionOwnership,actorUserId?:number,preferShiftId?:number):Promise<number>{
  try { await lockOpenBusinessDay(tx,{branchId:ownership.branchId,businessDayId:ownership.businessDayId!}); }
  catch { fail('لا يمكن تعديل أو مسح فاتورة يوم مغلق؛ يلزم إجراء تصحيح مستقل'); }
  const r=await new sql.Request(tx).input('branch',sql.Int,ownership.branchId).input('day',sql.Int,ownership.businessDayId)
    .input('actor',sql.Int,actorUserId??null).input('prefer',sql.Int,preferShiftId??null).query<{ID:number}>(`
      SELECT TOP 1 sm.ID FROM dbo.TblShiftMove sm WITH (UPDLOCK,HOLDLOCK)
      WHERE sm.BranchID=@branch AND sm.BusinessDayID=@day AND sm.Status=1
      ORDER BY CASE WHEN sm.UserID=@actor THEN 0 WHEN sm.ID=@prefer THEN 1 ELSE 2 END, sm.ID DESC`);
  const id=Number(r.recordset[0]?.ID);
  if(!Number.isSafeInteger(id)||id<=0) fail('وردية الفاتورة مقفولة ومفيش وردية مفتوحة في نفس الفرع واليوم تسجل عليها المرتجع؛ افتح وردية وحاول تاني');
  try { await lockShiftSessionForWrite(tx,{shiftSessionId:id,branchId:ownership.branchId,businessDayId:ownership.businessDayId!}); }
  catch { fail('تعذر حجز الوردية المفتوحة لتسجيل المرتجع؛ حاول تاني'); }
  return id;
}

/** Owner rule (2026-12-25): editing a paid single-method invoice may change its total. The cashier confirms
 * the refund / extra collection once; the difference is then posted as its own cash move on an open shift
 * (the actor's, else the invoice's own, else the latest open one), and the original collection stays. */
async function provePaymentDifference(tx:Transaction,args:{ownership:CorrectionOwnership;allocations:Allocation[];body:Record<string,any>;
  newTotal:number;total:number;refundShiftMoveId?:number;actorUserId?:number}):Promise<PaymentDifference>{
  const {allocations,body}=args;
  const method=allocations[0]!.paymentMethodId;
  const newCents=cents(args.newTotal), oldCents=cents(args.total);
  if(!Number.isSafeInteger(newCents)||newCents<=0) fail('إجمالي الفاتورة الجديد لازم يكون أكبر من صفر؛ لإلغاء الفاتورة كلها استخدم المسح');
  const next=exactAllocationMap(body.paymentAllocations ?? []);
  if(next.size!==1||!next.has(method)||next.get(method)!==newCents)
    fail('تغيير طريقة الدفع في فاتورة محصلة يحتاج حركة دفع مستقلة، ولم يتم تعديلها');
  const direction:'refund'|'collect'=newCents<oldCents?'refund':'collect';
  const amount=Math.abs(newCents-oldCents)/100;
  const confirmed=body.paymentDifferenceConfirmed;
  if(!confirmed||confirmed.direction!==direction||cents(confirmed.amount)!==Math.abs(newCents-oldCents)){
    const m=await new sql.Request(tx).input('method',sql.Int,method).query(`SELECT PaymentMethod FROM dbo.TblPaymentMethods WHERE PaymentID=@method`);
    const methodName=String(m.recordset[0]?.PaymentMethod??'').trim();
    const shown=Number.isInteger(amount)?String(amount):amount.toFixed(2);
    const confirmText=direction==='refund'?`رجّع للعميل ${shown} جنيه ${methodName}`.trim():`حصّل من العميل ${shown} جنيه زيادة ${methodName}`.trim();
    throw new InvoiceCorrectionError(confirmText,{code:'PAYMENT_DIFFERENCE_CONFIRM',confirmText,paymentDifference:{direction,amount,methodName}});
  }
  const shiftMoveId=args.refundShiftMoveId ?? await lockSameDayRefundShift(tx,args.ownership,args.actorUserId,args.ownership.shiftMoveId??undefined);
  return {direction,amount,newTotal:newCents/100,paymentMethodId:method,shiftMoveId};
}
