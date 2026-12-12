import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {readReferralCreditTotals} from './programCreditBalanceRead';
import {parseProgramId} from './programLifecycle';
import {DraftError} from './programDraftContract';
const fail=(code:string):never=>{throw new DraftError(code,409);};
function count(v:unknown):number{
 if(v==null||!Number.isSafeInteger(Number(v))||Number(v)<0)fail('REWARD_SNAPSHOT_INVALID');
 return Number(v);
}
function coins(v:unknown):number{
 if(v==null)fail('REWARD_SNAPSHOT_INVALID');
 const n=Number(v),m=Math.round(n*100);
 if(!Number.isSafeInteger(m)||m<0||m>9999999999||m/100!==n)fail('REWARD_SNAPSHOT_INVALID');
 return n;
}
/** Shared SELECT-only read model, called inside an authenticated or
 * disposable transaction. Recheck ownership before any ledger access.
 * Does not authorize purchasing, spending, fulfillment or refunds. */
export async function readOwnedUnifiedRewards(tx:Transaction,input:{tenantId:string;clientId:number}){
 const tenantId=parseProgramId(input.tenantId),clientId=input.clientId;
 if(!Number.isSafeInteger(clientId)||clientId<1||clientId>2147483647)fail('CREDIT_OWNER_NOT_FOUND');
 const request=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('client',sql.Int,clientId);
 const owner=await request().query(`SELECT ClientID FROM dbo.TblClient WITH(HOLDLOCK)
  WHERE TenantId=@tenant AND ClientID=@client;`);
 if(owner.recordset.length!==1)fail('CREDIT_OWNER_NOT_FOUND');
 const credit=await readReferralCreditTotals(tx,tenantId,clientId);
 const result=await request().query(`
  SELECT TOP(2) w.PointsBalance FROM dbo.TblClientLoyalty w WITH(HOLDLOCK)
  JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=w.ClientID
  WHERE c.TenantId=@tenant AND c.ClientID=@client AND w.IsActive=1;
  SELECT TOP(101) v.VoucherID,v.DiscountPercent,v.AllocationClaimID,
   a.AwardUnits,a.RewardUnit,a.ReferrerClientID AS AllocationOwner
  FROM dbo.TblReferralDiscountVoucher v WITH(HOLDLOCK)
  JOIN dbo.TblReferralVisitClaim c WITH(HOLDLOCK)
   ON c.TenantId=v.TenantId AND c.ClaimID=v.ClaimID AND c.ReferrerClientID=v.ReferrerClientID
  LEFT JOIN dbo.ReferralProgramAllocation a WITH(HOLDLOCK)
   ON a.TenantId=v.TenantId AND a.ClaimID=v.AllocationClaimID
  WHERE v.TenantId=@tenant AND v.ReferrerClientID=@client AND v.Status=N'ACTIVE'
   AND v.UsedInvID IS NULL AND c.Status IN(N'APPLIED',N'REVERSED')
   AND (v.ExpiresAtUtc IS NULL OR v.ExpiresAtUtc>SYSUTCDATETIME())
  ORDER BY v.IssuedAtUtc,v.VoucherID;`);
 const recordsets=result.recordsets;
 // The SQL batch must return exactly two positional result sets. A named,
 // absent or truncated result is not evidence of an empty wallet.
 if(!Array.isArray(recordsets)||recordsets.length!==2||
    !Array.isArray(recordsets[0])||!Array.isArray(recordsets[1])){
  throw new DraftError('REWARD_SNAPSHOT_INVALID',409);
 }
 const [wallets,rows]=recordsets;
 if(wallets.length>1)fail('REWARD_WALLET_AMBIGUOUS');
 if(rows.length>100)fail('REWARD_VOUCHER_PAGE_REQUIRED');
 const vouchers=rows.map((r:Record<string,unknown>)=>{
  const voucherId=count(r.VoucherID),percent=coins(r.DiscountPercent),discountBps=Math.round(percent*100);
  const dynamic=r.AllocationClaimID!=null;
  if(voucherId<1||discountBps<1||discountBps>=10000||
   (dynamic&&(count(r.AllocationClaimID)<1||r.RewardUnit!=='VOUCHER_BPS'||count(r.AwardUnits)!==discountBps||count(r.AllocationOwner)!==clientId))||
   (!dynamic&&discountBps!==2000))fail('REWARD_VOUCHER_INVALID');
  return {voucherId,discountBps,source:dynamic?'PROGRAM' as const:'LEGACY' as const,redemptionEnabled:false as const};
 });
 return {coins:wallets.length?coins(wallets[0].PointsBalance):null,promoCreditMinor:credit.availableMinor,
  creditEarnedMinor:credit.earnedMinor,creditSpentMinor:credit.spentMinor,vouchers,
  financiallyEnabled:false as const};
}
