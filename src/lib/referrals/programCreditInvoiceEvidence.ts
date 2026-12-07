import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {ReferralCheckoutError} from './referralCheckoutPolicy';

export type CreditInvoiceEvidence={clientId:number;amountMinor:number;restored:boolean};
const invalid=()=>new ReferralCheckoutError('REFERRAL_SCHEMA_UNAVAILABLE','بيانات رصيد الإحالات غير مكتملة',503);
/** These flags are from the caller's existing schema probe. Do not query
 * absent tables on pre-migration installations. A partial schema fails closed. */
export function creditRefundSchemaPresent(row:Record<string,unknown>|undefined){
 const spend=Number(row?.HasCreditSpend??0),restore=Number(row?.HasCreditRestoration??0);
 if(spend===0&&restore===0)return false;
 if(spend!==1||restore!==1||Number(row?.HasAllocations??0)!==1)throw invalid();
 return true;
}
export async function readCreditInvoiceEvidence(tx:Transaction,tenantId:string,invoiceId:number,lock:boolean):Promise<CreditInvoiceEvidence|null>{
 const hint=lock?' WITH(UPDLOCK,HOLDLOCK)':' WITH(HOLDLOCK)';
 const r=await new sql.Request(tx).input('tenantId',sql.UniqueIdentifier,tenantId).input('invId',sql.Int,invoiceId).query(`
  SELECT s.ClientID,s.AmountMinor,CASE WHEN EXISTS(
   SELECT 1 FROM dbo.ReferralProgramCreditRestoration r WITH(HOLDLOCK)
   WHERE r.TenantId=s.TenantId AND r.InvoiceID=s.InvoiceID) THEN 1 ELSE 0 END AS Restored
  FROM dbo.ReferralProgramCreditSpend s${hint}
  WHERE s.TenantId=@tenantId AND s.InvoiceID=@invId;`);
 if(r.recordset.length===0)return null;
 const v=r.recordset[0],clientId=Number(v.ClientID),amountMinor=Number(v.AmountMinor),restored=Number(v.Restored);
 if(r.recordset.length!==1||!Number.isSafeInteger(clientId)||clientId<1||clientId>2147483647||
   !Number.isSafeInteger(amountMinor)||amountMinor<1||amountMinor>1000000000||![0,1].includes(restored))throw invalid();
 return {clientId,amountMinor,restored:restored===1};
}
