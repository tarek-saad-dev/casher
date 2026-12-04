import 'server-only';
import {getPool,sql} from '@/lib/db';
import {getCutClubSession} from '@/lib/cut-club/memberOtp';
import {normalizeReferralCustomerCode} from './referralPreviewPolicy';

export type MemberReferralRead =
  | {status:'LINK_REQUIRED'|'NOT_ACTIVATED';code:null}
  | {status:'ACTIVE';code:string};

/** Read-only projection. No customer-provided owner IDs, no issuance, no wallet writes.
 * The authoritative paid-sale transaction owns activation and reward issuance.
 */
export async function readMemberReferral(token:unknown):Promise<MemberReferralRead|null>{
  const member=await getCutClubSession(token);
  if(!member)return null;
  if(member.linkStatus!=='ACTIVE'||!member.legacyClientId)return {status:'LINK_REQUIRED',code:null};
  const found=await (await getPool()).request()
    .input('tenant',sql.UniqueIdentifier,member.tenantId)
    .input('client',sql.Int,member.legacyClientId)
    .query<{Code:string}>(`
      SELECT TOP(2) r.Code
      FROM dbo.TblReferralCustomerCode r
      JOIN dbo.TblClient c ON c.TenantId=r.TenantId AND c.ClientID=r.ReferrerClientID
      WHERE r.TenantId=@tenant AND r.ReferrerClientID=@client
        AND r.ActivatedAtUtc IS NOT NULL
    `);
  if(found.recordset.length===0)return {status:'NOT_ACTIVATED',code:null};
  if(found.recordset.length!==1)throw Error('REFERRAL_LEDGER_INCONSISTENT');
  const code=normalizeReferralCustomerCode(found.recordset[0].Code);
  if(!code)throw Error('REFERRAL_LEDGER_INCONSISTENT');
  return {status:'ACTIVE',code};
}
