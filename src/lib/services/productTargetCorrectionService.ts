import 'server-only';
import {createHash} from 'node:crypto';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {dateYmd,minorUnits,positiveId,uuid,lockProductTargetTransaction,readProductPostingById,postProductTargetReversal,type ProductTargetScope} from './productTargetLedgerService';
import {productTargetReleaseConfig} from '@/lib/sales/productTargetReleasePolicy';
import {productTargetHistoryPresent} from '@/lib/sales/productTargetReleaseServer';

type Row=Record<string,unknown>;
const requireEvidence=(condition:unknown,message:string)=>{if(!condition)throw new Error(message);};
const request=(tx:Transaction,scope:ProductTargetScope,invoiceId:number)=>new sql.Request(tx)
  .input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
  .input('invoice',sql.Int,invoiceId);
const num=(x:unknown)=>Number(x);
const cents=(x:unknown)=>(x===null||x===undefined||!Number.isSafeInteger(Math.round(num(x)*100)))?NaN:Math.round(num(x)*100);
const snapshot=(value:unknown):Row=>{
  requireEvidence(typeof value==='string','Product correction snapshot missing');
  const row=JSON.parse(String(value)) as Row;
  requireEvidence(row&&typeof row==='object'&&row.header&&Array.isArray(row.details),'Product correction snapshot invalid');
  return row;
};
const header=(row:Row)=>row.header as Row;
const detail=(row:Row)=>row.details as Row[];
const productOnly=(rows:Row[])=>rows.length>0&&rows.every(r=>r.ProType==='pro');
/** Exact product/type/quantity multiset. Price and discount may change only if
 * the separately-proven same-money receipt remains unchanged. Cost evidence
 * survives only identical composition, and never comes from today's catalog.
 */
function composition(rows:Row[]):string {
 const out=rows.map(r=>{
   const id=num(r.ProID),qty=num(r.Qty),scaled=Math.round(qty*100);
   requireEvidence(positiveId(id)&&Number.isSafeInteger(scaled)&&scaled>0&&Math.abs(qty*100-scaled)<1e-6
      &&(r.ProType==='pro'||r.ProType==='serv'),'Product correction detail is ambiguous');
   return JSON.stringify([id,scaled,r.ProType]);
 });
 return JSON.stringify(out.sort());
}
async function hasSourceTable(tx:Transaction):Promise<boolean>{
 const r=await new sql.Request(tx).query("SELECT CASE WHEN OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NOT NULL THEN 1 ELSE 0 END AS ready");
 return r.recordset[0]?.ready===1;
}
const permits=new WeakMap<Transaction,Set<string>>();
const permitKey=(branchId:number,invoiceId:number)=>branchId+':'+invoiceId;
/** Only the audited correction route can authorize its low-level mutation,
 * after proving the exact original signed receipt. The event and product
 * accounting still must succeed before the same transaction commits. */
export function registerProductCorrectionMutation(tx:Transaction,scope:ProductTargetScope,invoiceId:number){
 requireEvidence(uuid(scope.tenantId)&&positiveId(scope.branchId)&&positiveId(scope.actorUserId)&&positiveId(invoiceId),'Invalid product correction scope');
 let set=permits.get(tx);if(!set){set=new Set();permits.set(tx,set);}
 set.add(permitKey(scope.branchId,invoiceId));
}
/** Shared legacy update/delete boundary. No caller boolean or browser field
 * grants the exception; only the exact transaction-scoped permit can do so. */
export async function assertProductMutationCoordinated(tx:Transaction,branchId:number,invoiceId:number){
 if(!await hasSourceTable(tx)){
   return;
 }
 const r=await new sql.Request(tx).input('branch',sql.Int,branchId).input('invoice',sql.Int,invoiceId).query(`
   SELECT TOP(1) InvID FROM dbo.ProductTargetEarning WITH(UPDLOCK,HOLDLOCK)
   WHERE BranchID=@branch AND InvType=N'مبيعات' AND InvID=@invoice;
 `);
 if(r.recordset.length&&!permits.get(tx)?.has(permitKey(branchId,invoiceId)))
   throw new Error('فاتورة المنتجات تحتاج تصحيحاً موثقاً قبل التعديل أو الحذف');
}

/** Used by mutation entry points that do NOT produce a proven, same-tx correction
 * event. A historical invoice with no product source remains untouched. */
export async function assertNoUncoordinatedProductMutation(tx:Transaction,scope:ProductTargetScope,invoiceId:number){
 if(!await hasSourceTable(tx)){
   if(productTargetReleaseConfig(scope).configured)throw new Error('Product target source schema missing');
   return;
 }
 const r=await request(tx,scope,invoiceId).query(`SELECT TOP(1) InvID FROM dbo.ProductTargetEarning WITH(UPDLOCK,HOLDLOCK)
 WHERE TenantID=@tenant AND BranchID=@branch AND InvType=N'مبيعات' AND InvID=@invoice`);
 if(r.recordset.length)throw new Error('Product invoice requires a verified correction transaction');
}

/** Only called after the audited sale mutation and immutable correction event
 * have both executed inside the caller's transaction. Any failure rolls back
 * the invoice, treasury, ledger and event together. */
export async function accountProductTargetCorrection(tx:Transaction,scope:ProductTargetScope,invoiceId:number,eventId:string){
 if(!await hasSourceTable(tx)){
   if(productTargetReleaseConfig(scope).configured)throw new Error('Product target source schema missing');
   return;
 }
 requireEvidence(uuid(scope.tenantId)&&positiveId(scope.branchId)&&positiveId(scope.actorUserId)&&positiveId(invoiceId)&&uuid(eventId),'Invalid product correction scope');
 const sourceRows=await request(tx,scope,invoiceId).query(`
  SELECT TOP(2) RequestID,SellerEmpID,OperatorUserID,CONVERT(nvarchar(10),BusinessDate,23) AS BusinessDate,NetMinor,EarnedMinor,ProvenCogsMinor
  FROM dbo.ProductTargetEarning WITH(UPDLOCK,HOLDLOCK) WHERE TenantID=@tenant AND BranchID=@branch AND InvType=N'مبيعات' AND InvID=@invoice;
 `);
 if(!sourceRows.recordset.length){
   // Once released, never create a product-only entitlement by editing an
   // untracked or mixed invoice that has no seller/receipt source proof.
   if(productTargetReleaseConfig(scope).configured||await productTargetHistoryPresent(new sql.Request(tx),scope)){
     const event=await request(tx,scope,invoiceId).input('event',sql.UniqueIdentifier,eventId).query(`
       SELECT Disposition,NewData FROM dbo.TblInvoiceCorrectionEvent WITH(HOLDLOCK)
       WHERE CorrectionEventId=@event AND TenantId=@tenant AND BranchId=@branch AND InvoiceType=N'مبيعات' AND InvoiceId=@invoice;
     `);
     requireEvidence(event.recordset.length===1,'Missing sale correction evidence');
     if(event.recordset[0].Disposition==='edit'&&productOnly(detail(snapshot(event.recordset[0].NewData))))
       throw new Error('إعادة تصنيف الفاتورة إلى منتجات تحتاج فاتورة بيع جديدة ببائع مثبت');
   }
   return;
 }
 requireEvidence(sourceRows.recordset.length===1,'Product correction source is ambiguous');
 await lockProductTargetTransaction(tx,scope);
 const src=sourceRows.recordset[0];
 const key={invType:'مبيعات' as const,invId:invoiceId,sourceRequestId:String(src.RequestID),sourceVersion:1 as const};
 const earned=minorUnits(src.EarnedMinor),net=minorUnits(src.NetMinor),date=dateYmd(src.BusinessDate);
 requireEvidence(earned===Math.floor((net+2)/5)&&positiveId(src.SellerEmpID)&&uuid(key.sourceRequestId),'Product source credit invalid');
 const events=await request(tx,scope,invoiceId).input('event',sql.UniqueIdentifier,eventId).query(`
   SELECT TOP(2) Disposition,ActorUserId,BeforeTotal,AfterTotal,OriginalCashTotal,ResultCashTotal,ReversalVerified,OldData,NewData,SourceAuditId
   FROM dbo.TblInvoiceCorrectionEvent WITH(HOLDLOCK)
   WHERE CorrectionEventId=@event AND TenantId=@tenant AND BranchId=@branch AND InvoiceType=N'مبيعات' AND InvoiceId=@invoice;
 `);
 const e=events.recordset[0];
 requireEvidence(events.recordset.length===1&&e.ActorUserId===scope.actorUserId&&(e.ReversalVerified===true||e.ReversalVerified===1)
  &&num(e.SourceAuditId)>0&&cents(e.BeforeTotal)===net,'Unverified product sale mutation');
 const old=snapshot(e.OldData),beforeHeader=header(old);
 requireEvidence(num(beforeHeader.invID)===invoiceId&&num(beforeHeader.BranchID)===scope.branchId&&beforeHeader.invType==='مبيعات'
   &&String(beforeHeader.invDate).slice(0,10)===date&&cents(beforeHeader.GrandTotal)===net,'Original product sale does not match correction event');
 const priorRows=await request(tx,scope,invoiceId).query(`
   SELECT TOP(1) CorrectionEventId,RevisionNo,Kind,EffectiveCogsMinor
   FROM dbo.ProductTargetCorrectionLink WITH(UPDLOCK,HOLDLOCK)
   WHERE TenantID=@tenant AND BranchID=@branch AND InvType=N'مبيعات' AND InvID=@invoice ORDER BY RevisionNo DESC;
 `);
 const prior=priorRows.recordset[0];
 if(prior&&String(prior.CorrectionEventId).toLowerCase()===eventId.toLowerCase())throw new Error('Product correction event already linked');
 const terminal=prior&&prior.Kind!=='unchanged_credit';
 let kind:'unchanged_credit'|'superseded'|'full_refund'|'full_void',effectiveCost:number|null=null;
 const after=String(e.Disposition)==='edit'?snapshot(e.NewData):null;
 const actual=await request(tx,scope,invoiceId).query(`
  SELECT BranchID,GrandTotal FROM dbo.TblinvServHead WITH(UPDLOCK,HOLDLOCK) WHERE invID=@invoice AND invType=N'مبيعات';
  SELECT ProID,Qty,ProType FROM dbo.TblinvServDetail WITH(HOLDLOCK) WHERE invID=@invoice AND invType=N'مبيعات';
 `);
 const actualSets=actual.recordsets as unknown as Row[][];
 if(after){
  const ah=header(after);
  requireEvidence(num(ah.invID)===invoiceId&&num(ah.BranchID)===scope.branchId&&ah.invType==='مبيعات'&&
    cents(e.AfterTotal)===net&&cents(ah.GrandTotal)===net&&cents(e.OriginalCashTotal)===cents(e.ResultCashTotal)&&
    actualSets[0]?.length===1&&num(actualSets[0][0].BranchID)===scope.branchId&&cents(actualSets[0][0].GrandTotal)===net&&
    composition(actualSets[1]??[])===composition(detail(after)),'Product same-money correction proof mismatch');
  if(terminal){
    requireEvidence(!productOnly(detail(after)),'Recreating a product entitlement requires a new verified sale');
    return;
  }
  requireEvidence(productOnly(detail(old)),'Original product-only lines no longer proven');
  if(productOnly(detail(after))){
    kind='unchanged_credit';
    const previousCost=prior?prior.EffectiveCogsMinor:src.ProvenCogsMinor;
    effectiveCost=composition(detail(old))===composition(detail(after))&&previousCost!==null?minorUnits(previousCost):null;
  } else kind='superseded';
 }else{
   requireEvidence((e.Disposition==='refund'||e.Disposition==='cancel')&&e.AfterTotal===null&&cents(e.ResultCashTotal)===0&&
     actualSets[0]?.length===0&&actualSets[1]?.length===0,'Product sale was not fully removed');
   if(terminal)return;
   requireEvidence(productOnly(detail(old)),'Original product-only lines no longer proven');
   if(e.Disposition==='refund'){
     const cashMoves=old.cashMoves as Row[];
     const reverseId=num(old.reversalCashMoveId);
     requireEvidence(Array.isArray(cashMoves)&&cashMoves.length===1&&positiveId(num(cashMoves[0].ID))&&positiveId(reverseId)&&cents(e.OriginalCashTotal)===net&&net>0,'Product refund proof missing');
     const cash=await request(tx,scope,invoiceId).input('original',sql.Int,num(cashMoves[0].ID)).input('reverse',sql.Int,reverseId).input('value',sql.BigInt,net).query(`
       SELECT r.ID FROM dbo.TblCashMove r WITH(HOLDLOCK) JOIN dbo.TblCashMove o WITH(HOLDLOCK) ON o.ID=r.ReversalOfCashMoveId
       WHERE r.ID=@reverse AND o.ID=@original AND o.IsReversed=1 AND o.BranchID=@branch AND r.BranchID=@branch
        AND o.PaymentMethodID=r.PaymentMethodID AND o.GrandTolal*100=@value AND r.GrandTolal=-o.GrandTolal AND r.inOut=o.inOut;
     `);
     requireEvidence(cash.recordset.length===1,'Product refund cash proof not exact');
     kind='full_refund';
   }else{
     requireEvidence(cents(e.OriginalCashTotal)===0&&Array.isArray(old.cashMoves)&&old.cashMoves.length===0,'Unpaid product cancellation has a collection');
     kind='full_void';
   }
 }
 // A no-fee earning is still an immutable source; zero never creates a ledger row.
 const postings=await request(tx,scope,invoiceId).input('source',sql.UniqueIdentifier,key.sourceRequestId).query(`
   SELECT PostingID FROM dbo.ProductTargetLedgerPosting WITH(UPDLOCK,HOLDLOCK)
   WHERE TenantID=@tenant AND BranchID=@branch AND InvType=N'مبيعات' AND InvID=@invoice AND SourceRequestID=@source AND SourceVersion=1 AND Kind=N'credit';
 `);
 requireEvidence(postings.recordset.length===(earned>0?1:0),'Exact original product posting is missing');
 const fingerprint=createHash('sha256').update(JSON.stringify({eventId:eventId.toLowerCase(),old:e.OldData,next:e.NewData,source:key.sourceRequestId.toLowerCase(),kind,actor:scope.actorUserId})).digest('hex');
 if(earned>0){
  const original=await readProductPostingById(tx,scope,postings.recordset[0].PostingID);
  requireEvidence(original.Kind==='credit'&&original.SellerEmpID===src.SellerEmpID&&original.EarnedMinor===earned&&original.NetMinor===net,'Original product credit mismatch');
  if(kind!=='unchanged_credit'){
   await request(tx,scope,invoiceId).input('source',sql.UniqueIdentifier,key.sourceRequestId).input('event',sql.UniqueIdentifier,eventId)
    .input('posting',sql.Int,original.PostingID).input('kind',sql.NVarChar(20),kind).input('date',sql.Date,date)
    .input('earned',sql.BigInt,earned).input('actor',sql.Int,scope.actorUserId).input('fingerprint',sql.Char(64),fingerprint).query(`
      INSERT dbo.ProductTargetEarningReversalProof(TenantID,BranchID,InvType,InvID,SourceRequestID,SourceVersion,OriginalPostingID,
       ReversalRequestID,ReversalKind,ReversalBusinessDate,EarnedMinor,ActorUserID,MutationFingerprint)
      VALUES(@tenant,@branch,N'مبيعات',@invoice,@source,1,@posting,@event,@kind,@date,@earned,@actor,@fingerprint);
    `);
   await postProductTargetReversal(tx,scope,key,{requestId:eventId,mutationFingerprint:fingerprint});
  }
 }
 await request(tx,scope,invoiceId).input('source',sql.UniqueIdentifier,key.sourceRequestId).input('event',sql.UniqueIdentifier,eventId)
   .input('prior',sql.UniqueIdentifier,prior?.CorrectionEventId??null).input('revision',sql.Int,(prior?.RevisionNo??1)+1)
   .input('kind',sql.NVarChar(30),kind).input('cost',sql.BigInt,effectiveCost).input('actor',sql.Int,scope.actorUserId)
   .input('fingerprint',sql.Char(64),fingerprint).query(`
     INSERT dbo.ProductTargetCorrectionLink(CorrectionEventId,TenantID,BranchID,InvType,InvID,SourceRequestID,RevisionNo,PriorCorrectionEventId,
       Kind,EffectiveCogsMinor,ActorUserID,MutationFingerprint)
     VALUES(@event,@tenant,@branch,N'مبيعات',@invoice,@source,@revision,@prior,@kind,@cost,@actor,@fingerprint);
   `);
}
