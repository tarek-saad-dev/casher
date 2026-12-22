import 'server-only';
import {getPool,sql} from '@/lib/db';
import {getCutClubSession,ClubAuthError} from '@/lib/cut-club/memberOtp';
import {activateCustomerReferralCodeInSale} from './referralCodeActivation.service';
import {normalizeReferralCustomerCode} from './referralPreviewPolicy';

/** Explicit, on-demand historical activation. No claims, vouchers or financial writes.
 * Revalidate the opaque session in the same serializable transaction as issuance.
 * The same tenant/customer lock and unique key as paid checkout serialize ownership.
 */
export async function activateHistoricalMemberReferral(token:unknown):Promise<void>{
  if(process.env.CUT_CLUB_HISTORICAL_REFERRAL_ACTIVATION_ENABLED!=='true')
    throw new ClubAuthError('REFERRAL_ACTIVATION_DISABLED',503);
  const tx=new sql.Transaction(await getPool());
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const member=await getCutClubSession(token,tx);
    if(!member)throw new ClubAuthError('SESSION_REQUIRED',401);
    if(member.linkStatus!=='ACTIVE'||!member.legacyClientId)throw new ClubAuthError('LINK_REQUIRED',409);
    const row=await new sql.Request(tx)
      .input('tenant',sql.UniqueIdentifier,member.tenantId)
      .input('client',sql.Int,member.legacyClientId)
      .query<{invID:number}>(`
        SELECT TOP(1) h.invID FROM dbo.TblClient c WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.TblinvServHead h ON h.ClientID=c.ClientID
        JOIN dbo.Location l ON l.LegacyBranchId=h.BranchID AND l.TenantId=c.TenantId
        WHERE c.TenantId=@tenant AND c.ClientID=@client AND h.invType=N'مبيعات'
        AND h.GrandTotal>0 AND h.Payment>=h.GrandTotal AND ISNULL(h.PayDue,0)<=0
        AND ISNULL(h.isActive,N'no')=N'no'
        ORDER BY h.invID DESC
      `);
    const invId=Number(row.recordset[0]?.invID);
    if(!Number.isSafeInteger(invId)||invId<=0)throw new ClubAuthError('PAID_VISIT_REQUIRED',409);
    const code=await activateCustomerReferralCodeInSale(tx,{tenantId:member.tenantId,referrerClientId:member.legacyClientId,invId,invType:'مبيعات'});
    if(!normalizeReferralCustomerCode(code))throw Error('REFERRAL_LEDGER_INCONSISTENT');
    await tx.commit();
  }catch(e){await tx.rollback().catch(()=>null);throw e;}
}
