import 'server-only';
import {getPool,sql} from '@/lib/db';
import {getCutClubSession} from '@/lib/cut-club/memberOtp';
import {normalizeReferralCustomerCode} from './referralPreviewPolicy';

export type MemberReferralSummary={successfulReferrals:number;availableRewards:number;usedRewards:number};
export type MemberReferralRead =
  | {status:'LINK_REQUIRED';code:null}
  | {status:'NOT_ACTIVATED'|'ACTIVE';code:string|null;canActivate:boolean;summary:MemberReferralSummary};

function count(v:unknown):number{
  if(v==null||!Number.isSafeInteger(Number(v))||Number(v)<0)throw Error('REFERRAL_LEDGER_INCONSISTENT');
  return Number(v);
}
/** Session-owned read model: no invitee identities, no payment or voucher mutation. */
export async function readMemberReferral(token:unknown):Promise<MemberReferralRead|null>{
  const member=await getCutClubSession(token);
  if(!member)return null;
  if(member.linkStatus!=='ACTIVE'||!member.legacyClientId)return {status:'LINK_REQUIRED',code:null};
  const found=await (await getPool()).request()
    .input('tenant',sql.UniqueIdentifier,member.tenantId)
    .input('client',sql.Int,member.legacyClientId)
    .query<{Code:string|null;HasPaid:number;SuccessfulReferrals:number;AvailableRewards:number;UsedRewards:number}>(`
      SELECT TOP(2) r.Code,
        CASE WHEN EXISTS(SELECT 1 FROM dbo.TblinvServHead h
          JOIN dbo.Location l ON l.LegacyBranchId=h.BranchID AND l.TenantId=c.TenantId
          WHERE h.ClientID=c.ClientID AND h.invType=N'مبيعات' AND h.GrandTotal>0
          AND h.Payment>=h.GrandTotal AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no')
        THEN 1 ELSE 0 END AS HasPaid,
        (SELECT COUNT_BIG(*) FROM dbo.TblReferralVisitClaim x
          WHERE x.TenantId=c.TenantId AND x.ReferrerClientID=c.ClientID AND x.Status=N'APPLIED') AS SuccessfulReferrals,
        (SELECT COUNT_BIG(*) FROM dbo.TblReferralDiscountVoucher v
          JOIN dbo.TblReferralVisitClaim x ON x.TenantId=v.TenantId AND x.ClaimID=v.ClaimID AND x.ReferrerClientID=v.ReferrerClientID
          WHERE v.TenantId=c.TenantId AND v.ReferrerClientID=c.ClientID
          AND v.Status=N'ACTIVE' AND v.UsedInvID IS NULL AND x.Status IN (N'APPLIED',N'REVERSED')
          AND (v.ExpiresAtUtc IS NULL OR v.ExpiresAtUtc>SYSUTCDATETIME())) AS AvailableRewards,
        (SELECT COUNT_BIG(*) FROM dbo.TblReferralDiscountVoucher v
          WHERE v.TenantId=c.TenantId AND v.ReferrerClientID=c.ClientID AND v.Status=N'USED') AS UsedRewards
      FROM dbo.TblClient c
      LEFT JOIN dbo.TblReferralCustomerCode r ON r.TenantId=c.TenantId AND r.ReferrerClientID=c.ClientID
        AND r.ActivatedAtUtc IS NOT NULL
      WHERE c.TenantId=@tenant AND c.ClientID=@client
    `);
  if(found.recordset.length!==1)throw Error('REFERRAL_LEDGER_INCONSISTENT');
  const row=found.recordset[0];
  if(![0,1].includes(Number(row.HasPaid)))throw Error('REFERRAL_LEDGER_INCONSISTENT');
  const code=row.Code===null?null:normalizeReferralCustomerCode(row.Code);
  if(row.Code!==null&&!code)throw Error('REFERRAL_LEDGER_INCONSISTENT');
  const summary={successfulReferrals:count(row.SuccessfulReferrals),availableRewards:count(row.AvailableRewards),usedRewards:count(row.UsedRewards)};
  const paid=Number(row.HasPaid)===1;
  return code&&paid?{status:'ACTIVE',code,canActivate:false,summary}:{status:'NOT_ACTIVATED',code:null,canActivate:paid&&process.env.CUT_CLUB_HISTORICAL_REFERRAL_ACTIVATION_ENABLED==='true',summary};
}
