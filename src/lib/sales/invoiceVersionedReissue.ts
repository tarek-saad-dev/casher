import 'server-only';
import { createHash } from 'node:crypto';
import { getPool,sql } from '@/lib/db';
import type { Transaction } from 'mssql';
import { InvoiceCorrectionError, type CorrectionProof } from './invoiceCorrectionGuard';
import { computeInvoiceItemsTotals } from './service-line-totals';
type Row=Record<string,any>;
export type VersionScope={tenantId:string;branchId:number;invoiceId:number};
export type VersionState={revision:number;priorEventId:string|null;priorAuditId:number|null};
export type VersionIntent={requestId:string;expectedRevisionToken:string;requestFingerprint:string};
export type VersionEvidence={
 requestId:string;requestFingerprint:string;revisionBefore:number;revisionAfter:number;priorEventId:string|null;
 beforeFingerprint:string;afterFingerprint:string;sameReceiptVerified:boolean;ledgerStable:boolean;noMutation:boolean;
};
const fail=(m:string):never=>{throw new InvoiceCorrectionError(m);};
function canonical(v:any):any {
 if(v instanceof Date)return v.toISOString();
 if(Array.isArray(v))return v.map(canonical).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().filter(k=>!['customerName','customerPhone','ProName','EmpName','PaymentMethodName'].includes(k)).map(k=>[k,canonical(v[k])]));
 return v;
}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(canonical(v))??'null').digest('hex');
const rows=(v:unknown):Row[]=>Array.isArray(v)?v:[];
export function versionSnapshotFingerprint(snapshot:Row):string{return hash(snapshot);}
export function versionToken(snapshot:Row,state:VersionState):string{return hash({snapshotHash:versionSnapshotFingerprint(snapshot),...state});}
export function createVersionIntent(body:Row):VersionIntent{
 const requestId=String(body.versionRequestId??'').toLowerCase(),expectedRevisionToken=String(body.expectedRevisionToken??'');
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId)||!/^[0-9a-f]{64}$/.test(expectedRevisionToken))
   fail('معاينة نسخة الفاتورة ومعرف الطلب مطلوبان');
 return {requestId,expectedRevisionToken,requestFingerprint:hash(body)};
}
export async function readInvoiceVersion(tx:Transaction,scope:VersionScope):Promise<VersionState>{
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId).input('invoice',sql.Int,scope.invoiceId)
 .query(`
   SELECT COUNT_BIG(*) AS Revision FROM dbo.TblInvoiceCorrectionEvent WITH (UPDLOCK,HOLDLOCK)
   WHERE TenantId=@tenant AND BranchId=@branch AND InvoiceId=@invoice AND InvoiceType=N'مبيعات';
   SELECT TOP(1) CorrectionEventId,SourceAuditId FROM dbo.TblInvoiceCorrectionEvent WITH (UPDLOCK,HOLDLOCK)
   WHERE TenantId=@tenant AND BranchId=@branch AND InvoiceId=@invoice AND InvoiceType=N'مبيعات'
   ORDER BY SourceAuditId DESC;
 `);
 const sets=r.recordsets as unknown as Row[][];
 const revision=Number(sets[0]?.[0]?.Revision),prior=sets[1]?.[0];
 if(!Number.isSafeInteger(revision)||revision<0||(revision>0&&!prior))fail('تعذر إثبات سلسلة نسخ الفاتورة');
 return {revision,priorEventId:prior?String(prior.CorrectionEventId):null,priorAuditId:prior?Number(prior.SourceAuditId):null};
}
export async function findVersionReplay(scope:VersionScope,intent:VersionIntent,actorUserId:number){
 const db=await getPool();
 const r=await db.request().input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId).input('invoice',sql.Int,scope.invoiceId)
 .input('request',sql.NVarChar(36),intent.requestId).query(`
   SELECT SourceAuditId,ActorUserId,NewData FROM dbo.TblInvoiceCorrectionEvent
   WHERE TenantId=@tenant AND BranchId=@branch AND InvoiceId=@invoice AND InvoiceType=N'مبيعات'
     AND Disposition=N'edit' AND ReasonCode=N'same_money_reissue'
     AND JSON_VALUE(CASE WHEN ISJSON(NewData)=1 THEN NewData END,'$.version.requestId')=@request
 `);
 if(!r.recordset.length)return null;
 if(r.recordset.length!==1)fail('طلب إعادة الإصدار متعارض');
 const e=r.recordset[0],v=JSON.parse(e.NewData).version as VersionEvidence;
 if(Number(e.ActorUserId)!==actorUserId||v.requestFingerprint!==intent.requestFingerprint)fail('معرف إعادة الإصدار مستخدم لطلب مختلف');
 return {invID:scope.invoiceId,invType:'مبيعات',updated:true,auditId:Number(e.SourceAuditId),versionedReissue:true,replayed:true,revision:v.revisionAfter};
}
/** Compare the actual persisted amounts and line identity, not client totals or notes. */
export function isExactReissuePayload(snapshot:Row,body:Row):boolean {
 const lineInput=rows(body.items);
 if(!lineInput.length || Number(snapshot.header?.ClientID??0)!==Number(body.clientId??0))return false;
 const totals=computeInvoiceItemsTotals(lineInput.map(i=>({sPrice:i.sPrice,qty:i.qty,discountPercent:i.dis??i.discount,discountValue:i.disVal,bonus:i.bonus})),{discountPercent:body.dis,discountValue:body.disVal});
 const minor=(v:unknown)=>Math.round(Number(v??0)*100);
 if(minor(snapshot.header?.GrandTotal)!==minor(totals.grandTotal)||minor(snapshot.header?.SubTotal)!==minor(totals.subTotal)||minor(snapshot.header?.Dis)!==minor(totals.headerDiscountPercent)||minor(snapshot.header?.DisVal)!==minor(totals.headerDiscountValue)||minor(snapshot.header?.TotalBonus)!==minor(totals.totalBonus))return false;
 const old=rows(snapshot.details).map(r=>[Number(r.ProID),Number(r.EmpID??0),minor(r.SPrice),Number(r.Qty),minor(r.Dis),minor(r.DisVal),minor(r.Bonus),minor(r.SValue),minor(r.SPriceAfterDis)]);
 const next=lineInput.map((i,k)=>{const l=totals.lines[k]!;return [Number(i.proId),Number(i.empId??0),minor(i.sPrice),Number(i.qty)>0?Number(i.qty):1,minor(l.discountPercent),minor(l.discountValue),minor(i.bonus),minor(l.grossAmount),minor(l.netAmount)];});
 return JSON.stringify(old.map(x=>JSON.stringify(x)).sort())===JSON.stringify(next.map(x=>JSON.stringify(x)).sort());
}
export function proveVersionedReissue(args:{intent:VersionIntent;state:VersionState;before:Row;after:Row;proof:CorrectionProof;pendingTargetScopes:number;willRecalculateLoyalty:boolean;noMutation:boolean}):VersionEvidence{
 const {intent,state,before,after,proof}=args;
 const beforeFingerprint=versionSnapshotFingerprint(before),afterFingerprint=versionSnapshotFingerprint(after);
 if(intent.expectedRevisionToken!==versionToken(before,state))fail('تغيرت نسخة الفاتورة؛ أعد تحميل المعاينة');
 if(proof.cashTotal<=0||proof.cashTotal!==proof.total)fail('إعادة الإصدار بنفس المال تحتاج تحصيل كامل مثبت');
 if(args.noMutation && beforeFingerprint!==afterFingerprint)fail('تغيرت البيانات رغم طلب إعادة إصدار مطابقة');
 const sameReceiptVerified=hash(before.payments)===hash(after.payments)&&hash(before.cashMoves)===hash(after.cashMoves)&&
   Number(before.header?.GrandTotal)===Number(after.header?.GrandTotal)&&Number(after.header?.GrandTotal)===proof.total;
 if(!sameReceiptVerified)fail('تغير التحصيل؛ تم رفض إعادة الإصدار');
 // The existing accounting callbacks still run. Never label SAFE while a target or loyalty process may alter employee ledger.
 const targetInputs=(snapshot:Row)=>rows(snapshot.details).map(r=>({ProID:r.ProID,EmpID:r.EmpID,ProType:r.ProType,SPrice:r.SPrice,SValue:r.SValue,SPriceAfterDis:r.SPriceAfterDis,Qty:r.Qty,Dis:r.Dis,DisVal:r.DisVal,Bonus:r.Bonus}));
 const ledgerStable=args.pendingTargetScopes===0&&!args.willRecalculateLoyalty&&
   hash(targetInputs(before))===hash(targetInputs(after))&&hash(before.loyaltyEntries)===hash(after.loyaltyEntries);
 return {requestId:intent.requestId,requestFingerprint:intent.requestFingerprint,revisionBefore:state.revision,revisionAfter:state.revision+1,priorEventId:state.priorEventId,beforeFingerprint,afterFingerprint,sameReceiptVerified,ledgerStable,noMutation:args.noMutation};
}
