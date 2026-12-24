import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import type { VersionEvidence } from './invoiceVersionedReissue';
import type { CorrectionOwnership, CorrectionProof } from './invoiceCorrectionGuard';

type Row = Record<string, unknown>;
const take=(row:Row,keys:string[])=>Object.fromEntries(keys.filter(k=>row[k]!==undefined).map(k=>[k,row[k]]));
function rows(value:unknown):Row[]{return Array.isArray(value)?value.filter((x):x is Row=>typeof x==='object'&&x!==null):[];}
/** No customer names/phones, notes, loyalty PII or raw global audit content. */
export function safeInvoiceCorrectionSnapshot(snapshot:Row|null):Row|null {
  if(!snapshot)return null;
  const header=snapshot.header;
  if(typeof header!=='object'||header===null)throw new Error('Invoice evidence header missing');
  return {
    header:take(header as Row,['invID','invType','invDate','BranchID','ClientID','SubTotal','Dis','DisVal','Tax','TaxVal','GrandTotal','TotalBonus','PayCash','PayVisa','PaymentMethodID']),
    details:rows(snapshot.details).map(r=>take(r,['ProID','EmpID','SPrice','SValue','SPriceAfterDis','Dis','DisVal','Qty','Bonus','ProType'])),
    payments:rows(snapshot.payments).map(r=>take(r,['PaymentMethodID','PayValue'])),
    cashMoves:rows(snapshot.cashMoves).map(r=>take(r,['ID','PaymentMethodID','GrandTolal','inOut'])),
  };
}

export async function recordInvoiceCorrectionEvent(tx:Transaction,args:{
  tenantId:string;invoiceId:number;ownership:CorrectionOwnership;actorUserId:number;actorDisplayName:string;
  reason:string;proof:CorrectionProof;oldData:Row|null;newData:Row|null;auditId:number;reversalCashMoveId?:number;versionEvidence?:VersionEvidence;
}):Promise<string>{
  const {proof,oldData,newData,ownership}=args;
  const old=safeInvoiceCorrectionSnapshot(oldData),next=safeInvoiceCorrectionSnapshot(newData);
  if(!old||!proof.disposition)throw new Error('Invoice correction evidence incomplete');
  const disposition=proof.disposition;
  if(args.versionEvidence){
    if(disposition!=='edit'||!next||!args.versionEvidence.sameReceiptVerified)throw new Error('Version proof incomplete');
    next.version=args.versionEvidence;
  }
  if(Math.round(Number((old.header as Row).GrandTotal)*100)!==Math.round(proof.total*100)) throw new Error('Before total mismatch');
  if(disposition==='edit' && (!next || Math.round(Number((next.header as Row).GrandTotal)*100)!==Math.round(proof.total*100))) throw new Error('After total mismatch');
  const resultCashTotal=disposition==='edit'?proof.cashTotal:0;
  const verified=disposition==='edit'||disposition==='cancel'||Number.isSafeInteger(args.reversalCashMoveId);
  if(disposition==='edit' && (!next || JSON.stringify(rows(old.payments).map(r=>JSON.stringify(r)).sort())!==JSON.stringify(rows(next.payments).map(r=>JSON.stringify(r)).sort()) || JSON.stringify(rows(old.cashMoves).map(r=>JSON.stringify(r)).sort())!==JSON.stringify(rows(next.cashMoves).map(r=>JSON.stringify(r)).sort())))throw new Error('Edit unexpectedly changed collection evidence');
  if(!verified)throw new Error('Refund reversal proof missing');
  if(disposition==='refund')old.reversalCashMoveId=args.reversalCashMoveId;
  const eventId=randomUUID();
  await new sql.Request(tx)
    .input('eventId',sql.UniqueIdentifier,eventId).input('tenant',sql.UniqueIdentifier,args.tenantId)
    .input('branch',sql.Int,ownership.branchId).input('invoice',sql.Int,args.invoiceId)
    .input('day',sql.Int,ownership.businessDayId).input('shift',sql.Int,ownership.shiftMoveId)
    .input('actor',sql.Int,args.actorUserId).input('actorName',sql.NVarChar(160),args.actorDisplayName.slice(0,160))
    .input('disposition',sql.NVarChar(20),disposition)
    .input('reasonCode',sql.NVarChar(40),args.versionEvidence?'same_money_reissue':disposition==='edit'?'user_correction':disposition==='refund'?'refund_confirmed':'unpaid_cancel')
    .input('reason',sql.NVarChar(500),args.reason.slice(0,500))
    .input('before',sql.Decimal(18,2),proof.total).input('after',sql.Decimal(18,2),disposition==='edit'?proof.total:null)
    .input('oldCash',sql.Decimal(18,2),proof.cashTotal).input('newCash',sql.Decimal(18,2),resultCashTotal)
    .input('verified',sql.Bit,verified).input('oldData',sql.NVarChar(sql.MAX),JSON.stringify(old))
    .input('newData',sql.NVarChar(sql.MAX),next?JSON.stringify(next):null).input('auditId',sql.BigInt,args.auditId)
    .query(`
      INSERT dbo.TblInvoiceCorrectionEvent(CorrectionEventId,TenantId,BranchId,InvoiceId,InvoiceType,
        OriginalBusinessDayId,OriginalShiftId,ActorUserId,ActorDisplayName,Disposition,ReasonCode,Reason,
        BeforeTotal,AfterTotal,OriginalCashTotal,ResultCashTotal,ReversalVerified,OldData,NewData,SourceAuditId)
      VALUES(@eventId,@tenant,@branch,@invoice,N'مبيعات',@day,@shift,@actor,@actorName,@disposition,@reasonCode,@reason,
        @before,@after,@oldCash,@newCash,@verified,@oldData,@newData,@auditId)
    `);
  return eventId;
}
