import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {parseProgramId} from './programLifecycle';
import {DraftError} from './programDraftContract';
import {matchCustomerSegments,type CustomerSegmentFacts} from './programSegments';
const validId=(x:number)=>Number.isSafeInteger(x)&&x>0&&x<=2147483647;
/** Current read-only snapshot, not an as-of historical calculation.
 * No financial authorization; real POS/refund semantics still need proof.
 * Counts paid invoices (not necessarily distinct physical visits).
 */
type SegmentInput={tenantId:string;clientId:number;keys:readonly string[];excludeInvoiceId?:number;recentSince?:Date};
export async function readCustomerSegmentSnapshot(tx:Transaction,input:SegmentInput){
 const tenantId=parseProgramId(input.tenantId);
 if(!validId(input.clientId)||(input.excludeInvoiceId!==undefined&&!validId(input.excludeInvoiceId)))throw new DraftError('INVALID_SEGMENT_OWNER',400);
 // Parse before querying. Unknown keys never silently qualify.
 matchCustomerSegments(input.keys,{paidInvoiceCount:0,paidSpendMinor:0,loyaltyActive:false,cutClubLinked:false});
 const result=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId)
  .input('client',sql.Int,input.clientId).input('exclude',sql.Int,input.excludeInvoiceId??null)
  .input('since',sql.DateTime,input.recentSince??null).query(`
 SELECT c.ClientID,visits.PaidCount,visits.PaidMinor,visits.RecentPaidCount,loyalty.ActiveCount,
  CASE WHEN EXISTS(
   SELECT 1 FROM dbo.CutClubMemberAccount a WITH(HOLDLOCK)
   WHERE a.TenantId=c.TenantId AND a.LegacyClientID=c.ClientID AND a.LinkStatus='ACTIVE'
    AND a.PhoneNormalized=CASE
     WHEN LEN(cleaned.MobileClean)=11 AND cleaned.MobileClean LIKE '01[0125]%' THEN '2'+cleaned.MobileClean
     WHEN LEN(cleaned.MobileClean)=14 AND cleaned.MobileClean LIKE '00201[0125]%' THEN SUBSTRING(cleaned.MobileClean,3,12)
     ELSE cleaned.MobileClean END
  ) THEN 1 ELSE 0 END AS ClubLinked
 FROM dbo.TblClient c WITH(HOLDLOCK)
 JOIN dbo.Tenant t ON t.TenantId=c.TenantId AND t.Status=N'active'
 CROSS APPLY(SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
  LTRIM(RTRIM(c.Mobile)), ' ', ''), '-', ''), '+', ''), '(', ''), ')', '') AS MobileClean) cleaned
 CROSS APPLY(
  SELECT COUNT_BIG(*) AS PaidCount,
   COALESCE(SUM(CONVERT(DECIMAL(38,0),ROUND(h.GrandTotal*100,0))),0) AS PaidMinor,
   COALESCE(SUM(CASE WHEN @since IS NOT NULL AND h.invDate>=@since THEN 1 ELSE 0 END),0) AS RecentPaidCount
  FROM dbo.TblinvServHead h WITH(HOLDLOCK)
  WHERE h.ClientID=c.ClientID AND h.invType=N'مبيعات' AND h.GrandTotal>0
   AND h.Payment>=h.GrandTotal AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
   AND (@exclude IS NULL OR h.invID<>@exclude)
   AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.TenantId=c.TenantId AND l.LegacyBranchId=h.BranchID)
   AND (SELECT COALESCE(SUM(p.PayValue),0) FROM dbo.TblinvServPayment p WITH(HOLDLOCK)
    WHERE p.invID=h.invID AND p.invType=h.invType)=h.GrandTotal
 ) visits
 CROSS APPLY(
  SELECT COUNT_BIG(*) AS ActiveCount FROM dbo.TblClientLoyalty cl WITH(HOLDLOCK)
  WHERE cl.ClientID=c.ClientID AND cl.IsActive=1
 ) loyalty
 WHERE c.TenantId=@tenant AND c.ClientID=@client;`);
 if(result.recordset.length!==1)throw new DraftError('SEGMENT_OWNER_NOT_FOUND',404);
 const r=result.recordset[0],active=Number(r.ActiveCount);
 if(!Number.isSafeInteger(active)||active<0||active>1||![0,1].includes(Number(r.ClubLinked)))throw new DraftError('AMBIGUOUS_SEGMENT_FACTS',409);
 const facts:CustomerSegmentFacts={paidInvoiceCount:Number(r.PaidCount),paidSpendMinor:Number(r.PaidMinor),loyaltyActive:active===1,cutClubLinked:Number(r.ClubLinked)===1};
 const recentPaidCount=Number(r.RecentPaidCount??0);
 const segments=matchCustomerSegments(input.keys,facts);
 // Only reported when asked; without a cut-off every paid visit counts as recent.
 type Snapshot={facts:typeof facts;segments:typeof segments;recentPaidCount?:number};
 if(!input.recentSince)return {facts,segments} as Snapshot;
 return {facts,segments,recentPaidCount:Number.isSafeInteger(recentPaidCount)&&recentPaidCount>=0?recentPaidCount:facts.paidInvoiceCount} as Snapshot;
}

/** Retain the original isolated test entrypoint. */
export async function readDisposableCustomerSegments(tx:Transaction,input:SegmentInput){
 await assertDisposableReferralTransaction(tx);
 return readCustomerSegmentSnapshot(tx,input);
}
