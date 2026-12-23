import 'server-only';
import { createHash } from 'node:crypto';
import type { Transaction, ConnectionPool } from 'mssql';
import { getPool, sql } from '@/lib/db';

export const HISTORICAL_HIGHLIGHTS_CORRECTION = {
  tenantCode:'CASHER_BOOT', branchCode:'CAMP_CAESAR', invoiceId:12128, detailId:39331, productId:1057,
  name:'Full Highlights', netMinor:80000, newType:'serv',
  authority:'CUT_BOOKING_SERVICE_1057_OWNER_CONFIRMED',
} as const;
export const historicalHighlightsEnabled=()=>process.env.CUT_HISTORICAL_12128_TYPE_CORRECTION_ENABLED==='true';
export class HistoricalTypeError extends Error {readonly statusCode=409;}
const fail=(message:string):never=>{throw new HistoricalTypeError(message);};
type Row=Record<string,any>;
export type HistoricalTypeScope={tenantId:string;branchId:number;actorUserId:number;actorName:string};
export type HistoricalTypeState={head:Row;target:Row;lines:Row[];payments:Row[];cash:Row[];enabledTriggerCount:number;triggerDefinitionVisible:boolean};
export type HistoricalTypePreview={state:HistoricalTypeState;fingerprint:string;canApply:boolean;reason:string|null};
const norm=(v:unknown)=>String(v??'').trim().toLowerCase();
const typed=(v:unknown)=>['serv','service','services','pro','product','products'].includes(norm(v));
const product=(v:unknown)=>['pro','product','products'].includes(norm(v));
const minor=(v:unknown)=>Math.round(Number(v)*100);
const stable=(x:unknown)=>JSON.stringify(x);
export function historicalFingerprint(state:HistoricalTypeState):string {
  return createHash('sha256').update(stable(state)).digest('hex');
}
export function historicalEligibility(state:HistoricalTypeState):string|null {
  const c=HISTORICAL_HIGHLIGHTS_CORRECTION,t=state.target;
  if(!['مبيعات','مبيعات بالكارت'].includes(String(state.head.InvoiceType))||Number(state.head.InvoiceId)!==c.invoiceId||
     Number(t.DetailId)!==c.detailId||Number(t.ProductId)!==c.productId||String(t.ProductName)!==c.name||minor(t.LineNet)!==c.netMinor)
    return 'الفاتورة أو البند أو القيمة لا تطابق الدليل';
  if(product(t.RecordedLineType)||product(t.CatalogType)||product(t.CategoryType))
    return 'يوجد دليل تصنيف منتج صريح؛ لا يمكن تغييره تلقائيًا';
  if(typed(t.RecordedLineType))return 'نوع البند مثبت بالفعل؛ لا تعديل تاريخي مطلوب';
  if(!state.triggerDefinitionVisible||state.enabledTriggerCount!==0)return 'تعذر إثبات عدم وجود آثار جانبية لكتابة نوع البند';
  if(!state.cash.length||state.cash.some(r=>r.InOut!=='in'||Number(r.Amount)<=0||!Number.isFinite(Number(r.Amount))||Boolean(r.IsReversed)||r.ReversalOfId!=null||Boolean(r.HasReversalChild)))
    return 'تحصيل الفاتورة غير مثبت بالكامل أو توجد حركة عكس';
  const amount=state.cash.reduce((sum,r)=>sum+minor(r.Amount),0);
  if(amount!==minor(state.head.GrandTotal))return 'تحصيل الفاتورة لا يطابق إجماليها';
  return null;
}
export function assertTypeOnlyChange(before:HistoricalTypeState,after:HistoricalTypeState):void {
  if(norm(after.target.RecordedLineType)!=='serv')fail('نوع البند لم يتغير إلى خدمة');
  const target={...after.target,RecordedLineType:before.target.RecordedLineType};
  const lines=after.lines.map(r=>Number(r.DetailId)===HISTORICAL_HIGHLIGHTS_CORRECTION.detailId?{...r,RecordedLineType:before.target.RecordedLineType}:r);
  if(historicalFingerprint(before)!==historicalFingerprint({...after,target,lines}))
    fail('تغير مبلغ أو بيانات أخرى غير نوع البند؛ تم رفض التصحيح');
}

async function loadExactState(executor:ConnectionPool|Transaction,scope:HistoricalTypeScope,lock:boolean):Promise<HistoricalTypeState>{
  const c=HISTORICAL_HIGHLIGHTS_CORRECTION;
  const req=()=> (lock?new sql.Request(executor as Transaction):(executor as ConnectionPool).request())
    .input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
    .input('branchCode',sql.NVarChar(64),c.branchCode).input('tenantCode',sql.NVarChar(64),c.tenantCode)
    .input('invoice',sql.Int,c.invoiceId).input('detail',sql.Int,c.detailId).input('product',sql.Int,c.productId);
  const hints=lock?'WITH (UPDLOCK,HOLDLOCK)':'';
  const found=await req().query(`
    SELECT l.LegacyBranchId FROM dbo.Location l JOIN dbo.Tenant t ON t.TenantId=l.TenantId
    JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId
    WHERE l.LegacyBranchId=@branch AND l.TenantId=@tenant AND t.Code=@tenantCode AND t.Status=N'active'
      AND l.Status=N'active' AND l.BranchCode=@branchCode AND b.BranchCode=@branchCode AND b.IsActive=1;
    SELECT COUNT_BIG(*) AS CandidateCount FROM dbo.TblinvServHead h ${hints}
      WHERE h.invID=@invoice AND h.invType IN(N'مبيعات',N'مبيعات بالكارت');
    SELECT h.invType AS InvoiceType,h.invID AS InvoiceId,h.BranchID,h.BusinessDayID,h.ShiftMoveID,
      CONVERT(char(10),h.invDate,23) AS InvoiceDate,h.GrandTotal,h.SubTotal,h.Dis,h.DisVal,h.TotalBonus
      FROM dbo.TblinvServHead h ${hints} WHERE h.invID=@invoice AND h.BranchID=@branch
      AND h.invType IN(N'مبيعات',N'مبيعات بالكارت') AND h.invDate>='20261201' AND h.invDate<'20261224';
  `);
  const sets=found.recordsets as unknown as Row[][];
  if(sets[0]?.length!==1||Number(sets[1]?.[0]?.CandidateCount)!==1||sets[2]?.length!==1)
    fail('تعذر إثبات الفاتورة الأصلية في فرع كامب شيزار دون تعارض');
  const head=sets[2]![0]!;
  const typedReq=()=>req().input('type',sql.NVarChar(20),head.InvoiceType);
  const results=await typedReq().query(`
    SELECT d.ID AS DetailId,d.ProID AS ProductId,p.ProName AS ProductName,d.ProType AS RecordedLineType,
      p.ProType AS CatalogType,cat.CatType AS CategoryType,
      CASE WHEN ISNULL(d.SValue,0)>0 THEN ISNULL(d.SValue,0)-ISNULL(d.DisVal,0)
           ELSE ISNULL(d.Qty,1)*ISNULL(d.SPrice,0)-ISNULL(d.DisVal,0) END AS LineNet
    FROM dbo.TblinvServDetail d ${hints}
    JOIN dbo.TblPro p ON p.ProID=d.ProID AND p.TenantId=@tenant
    LEFT JOIN dbo.TblCat cat ON cat.CatID=p.CatID AND cat.TenantId=p.TenantId
    WHERE d.ID=@detail AND d.invID=@invoice AND d.invType=@type AND d.ProID=@product;
    SELECT d.ID AS DetailId,d.ProID AS ProductId,d.EmpID,d.ProType AS RecordedLineType,d.SPrice,d.SValue,d.SPriceAfterDis,
      d.Qty,d.Dis,d.DisVal,d.Bonus FROM dbo.TblinvServDetail d ${hints}
      WHERE d.invID=@invoice AND d.invType=@type ORDER BY d.ID;
    SELECT p.ID,p.PaymentMethodID,p.PayValue,p.ShiftMoveID,CONVERT(char(10),p.PayDate,23) AS PayDate
      FROM dbo.TblinvServPayment p ${hints} WHERE p.invID=@invoice AND p.invType=@type ORDER BY p.ID;
    SELECT c.ID,c.PaymentMethodID,c.GrandTolal AS Amount,c.inOut AS InOut,c.BranchID,c.BusinessDayID,c.ShiftMoveID,
      CONVERT(char(10),c.invDate,23) AS ReceiptDate,ISNULL(c.IsReversed,0) AS IsReversed,c.ReversalOfCashMoveId AS ReversalOfId,
      CONVERT(int,CASE WHEN EXISTS(SELECT 1 FROM dbo.TblCashMove r WHERE r.ReversalOfCashMoveId=c.ID) THEN 1 ELSE 0 END) AS HasReversalChild
      FROM dbo.TblCashMove c ${hints} WHERE c.invID=@invoice AND c.invType=@type ORDER BY c.ID;
    SELECT COUNT(*) AS EnabledTriggerCount,
      CONVERT(int,HAS_PERMS_BY_NAME(N'dbo.TblinvServDetail',N'OBJECT',N'VIEW DEFINITION')) AS DefinitionVisible
      FROM sys.triggers WHERE parent_id=OBJECT_ID(N'dbo.TblinvServDetail') AND is_disabled=0;
  `);
  const r=results.recordsets as unknown as Row[][];
  if(r[0]?.length!==1||r[1]?.filter(l=>Number(l.DetailId)===c.detailId).length!==1||
     r[3]?.some(x=>Number(x.BranchID)!==scope.branchId||String(x.ReceiptDate)<'2026-12-01'||String(x.ReceiptDate)>'2026-12-23'))
    fail('تفاصيل الفاتورة أو التحصيل خارج نطاق الدليل');
  return {head,target:r[0]![0]!,lines:r[1]??[],payments:r[2]??[],cash:r[3]??[],
    enabledTriggerCount:Number(r[4]?.[0]?.EnabledTriggerCount??-1),triggerDefinitionVisible:Number(r[4]?.[0]?.DefinitionVisible)===1};
}
export async function previewHistoricalHighlights(scope:HistoricalTypeScope):Promise<HistoricalTypePreview>{
  const state=await loadExactState(await getPool(),scope,false);
  const reason=historicalEligibility(state);
  return {state,fingerprint:historicalFingerprint(state),canApply:reason===null,reason};
}
export async function lockHistoricalHighlights(tx:Transaction,scope:HistoricalTypeScope,expectedFingerprint:string):Promise<HistoricalTypeState>{
  const state=await loadExactState(tx,scope,true);
  if(historicalFingerprint(state)!==expectedFingerprint)fail('تغيرت بيانات الفاتورة منذ المعاينة؛ أعد المعاينة');
  const reason=historicalEligibility(state);
  if(reason)fail(reason);
  return state;
}
export async function updateHistoricalHighlightsType(tx:Transaction,scope:HistoricalTypeScope,before:HistoricalTypeState):Promise<HistoricalTypeState>{
  const c=HISTORICAL_HIGHLIGHTS_CORRECTION;
  const updated=await new sql.Request(tx).input('branch',sql.Int,scope.branchId).input('tenant',sql.UniqueIdentifier,scope.tenantId)
    .input('invoice',sql.Int,c.invoiceId).input('detail',sql.Int,c.detailId).input('product',sql.Int,c.productId)
    .input('type',sql.NVarChar(20),before.head.InvoiceType).input('prior',sql.NVarChar(50),before.target.RecordedLineType??null)
    .query(`
      UPDATE d SET ProType=N'serv'
      FROM dbo.TblinvServDetail d JOIN dbo.TblinvServHead h ON h.invID=d.invID AND h.invType=d.invType
      JOIN dbo.TblPro p ON p.ProID=d.ProID AND p.TenantId=@tenant
      LEFT JOIN dbo.TblCat cat ON cat.CatID=p.CatID AND cat.TenantId=p.TenantId
      WHERE d.ID=@detail AND d.invID=@invoice AND d.invType=@type AND d.ProID=@product AND h.BranchID=@branch
        AND (d.ProType=@prior OR (d.ProType IS NULL AND @prior IS NULL))
        AND LOWER(LTRIM(RTRIM(ISNULL(d.ProType,N'')))) NOT IN(N'serv',N'service',N'services',N'pro',N'product',N'products')
        AND LOWER(LTRIM(RTRIM(ISNULL(p.ProType,N'')))) NOT IN(N'pro',N'product',N'products')
        AND LOWER(LTRIM(RTRIM(ISNULL(cat.CatType,N'')))) NOT IN(N'pro',N'product',N'products')
        AND p.ProName=N'Full Highlights'
        AND CASE WHEN ISNULL(d.SValue,0)>0 THEN ISNULL(d.SValue,0)-ISNULL(d.DisVal,0)
                 ELSE ISNULL(d.Qty,1)*ISNULL(d.SPrice,0)-ISNULL(d.DisVal,0) END=800
        AND (SELECT COUNT_BIG(*) FROM dbo.TblinvServHead other WHERE other.invID=@invoice AND other.invType IN(N'مبيعات',N'مبيعات بالكارت'))=1
        AND EXISTS(SELECT 1 FROM dbo.Location l JOIN dbo.Tenant t ON t.TenantId=l.TenantId
          JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId WHERE l.LegacyBranchId=@branch AND l.TenantId=@tenant
            AND l.BranchCode=N'CAMP_CAESAR' AND b.BranchCode=N'CAMP_CAESAR' AND b.IsActive=1 AND l.Status=N'active' AND t.Code=N'CASHER_BOOT' AND t.Status=N'active')
    `);
  if(updated.rowsAffected[0]!==1)fail('تغير البند قبل التحديث؛ تم التراجع');
  const after=await loadExactState(tx,scope,true);
  assertTypeOnlyChange(before,after);
  return after;
}
