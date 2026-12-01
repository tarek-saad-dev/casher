import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {requireDecemberReception} from '@/lib/campaigns/december-exam/receptionAuth';
import {decemberPhoneSql,decemberCanonicalPhoneSql} from '@/lib/campaigns/december-exam/phoneSql';
import {getPool,sql} from '@/lib/db';
import {DECEMBER_CAMPAIGN_CODE} from '@/lib/campaigns/december-exam/registrationRepository';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private,no-store','X-Robots-Tag':'noindex'}});
/** Sequential group checkout helper. Does not create, edit or pay invoices. */
export async function GET(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 if(process.env.DECEMBER_EXAM_POS_PREVIEW_ENABLED!=='true'||auth.tenantId.toLowerCase()!==process.env.DECEMBER_EXAM_TENANT_ID?.toLowerCase())return reply({ok:false,code:'CAMPAIGN_UNAVAILABLE'},503);
 const code=req.nextUrl.searchParams.get('code')?.trim().toUpperCase();
 if(!code||!/^CUT-[A-F0-9]{16}$/.test(code))return reply({ok:false,code:'INVALID_CODE'},400);
 const member=req.nextUrl.searchParams.get('member');
 if(member!==null&&!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(member))return reply({ok:false,code:'INVALID_REQUEST'},400);
 try{
 if(member){
  const staff=await requireDecemberReception();if(!isAuthResult(staff))return staff;
  if(staff.tenantId.toLowerCase()!==auth.tenantId.toLowerCase())return reply({ok:false,code:'NOT_FOUND'},404);
  const db=await getPool();
  const target=await db.request().input('tenant',sql.UniqueIdentifier,auth.tenantId).input('campaign',sql.VarChar(48),DECEMBER_CAMPAIGN_CODE).input('code',sql.VarChar(32),code).input('member',sql.UniqueIdentifier,member).query<{ClientId:number|null;PhoneNormalized:string;ReferralCode:string;DisplayName:string}>(`
   SELECT i.ClientId,i.PhoneNormalized,i.ReferralCode,i.DisplayName
   FROM dbo.CutOfferParticipant p
   JOIN dbo.CutOfferCampaign c ON c.TenantId=p.TenantId AND c.CampaignId=p.CampaignId
   JOIN dbo.CutOfferParticipant i ON i.TenantId=p.TenantId AND i.CampaignId=p.CampaignId AND i.ParticipantId=@member
   WHERE p.TenantId=@tenant AND c.Code=@campaign AND c.Status='ACTIVE' AND c.StartsAtUtc<=SYSUTCDATETIME() AND c.EndsAtUtc>SYSUTCDATETIME()
   AND p.ReferralCode=@code AND (p.ParticipantId=i.ParticipantId OR EXISTS(
    SELECT 1 FROM dbo.CutOfferReferral r WHERE r.TenantId=p.TenantId AND r.CampaignId=p.CampaignId AND r.InviterId=p.ParticipantId AND r.InviteeId=i.ParticipantId AND r.Status='PENDING'))
   AND NOT EXISTS(SELECT 1 FROM dbo.CutOfferRedemption d WHERE d.TenantId=i.TenantId AND d.CampaignId=i.CampaignId AND d.ParticipantId=i.ParticipantId)
   AND NOT EXISTS(SELECT 1 FROM dbo.CutOfferRedemption d WHERE d.TenantId=p.TenantId AND d.CampaignId=p.CampaignId AND d.ParticipantId=p.ParticipantId)
  `);
  const t=target.recordset[0];if(!t)return reply({ok:false,code:'NOT_FOUND'},404);
  const matches=await db.request().input('tenant',sql.UniqueIdentifier,auth.tenantId).input('phone',sql.VarChar(16),t.PhoneNormalized).query(`
   SELECT TOP(2) cl.ClientID,cl.Name,cl.Mobile,cl.BirthDate,cl.Address,cl.RegisterDate,cl.Notes,cl.CameFrom,cl.CameFromDetails,cl.ReferralCode
   FROM dbo.TblClient cl CROSS APPLY(SELECT ${decemberPhoneSql('cl.Mobile')} AS clean) m
   WHERE cl.TenantId=@tenant AND ${decemberCanonicalPhoneSql}=@phone ORDER BY cl.ClientID
  `);
  if(matches.recordset.length>1)return reply({ok:false,code:'IDENTITY_DUPLICATE_REVIEW'},409);
  const customer=matches.recordset[0];
  if(t.ClientId!==null&&customer?.ClientID!==t.ClientId)return reply({ok:false,code:'IDENTITY_MISMATCH'},409);
  // Exact membership and role checked; no bulk disclosure of unlinked phones.
  return reply({ok:true,groupCode:code,registrationCode:t.ReferralCode,customer:customer??null,...(!customer?{prefill:{name:t.DisplayName,phone:t.PhoneNormalized}}:{})});
 }
 const r=await (await getPool()).request().input('tenant',sql.UniqueIdentifier,auth.tenantId).input('campaign',sql.VarChar(48),DECEMBER_CAMPAIGN_CODE).input('code',sql.VarChar(32),code).query(`
 SELECT p.ParticipantId,p.DisplayName,p.ClientId,p.IdentityVerifiedAtUtc,c.Friend1Pct,c.Friend2Pct,c.Friend3Pct,
 CASE WHEN c.Status='ACTIVE' AND c.StartsAtUtc<=SYSUTCDATETIME() AND c.EndsAtUtc>SYSUTCDATETIME() THEN 1 ELSE 0 END Active,
 CASE WHEN EXISTS(SELECT 1 FROM dbo.CutOfferRedemption d WHERE d.TenantId=p.TenantId AND d.CampaignId=p.CampaignId AND d.ClientId=p.ClientId) THEN 1 ELSE 0 END Used
 FROM dbo.CutOfferParticipant p JOIN dbo.CutOfferCampaign c ON c.TenantId=p.TenantId AND c.CampaignId=p.CampaignId
 WHERE p.TenantId=@tenant AND c.Code=@campaign AND p.ReferralCode=@code;
 SELECT TOP(100) i.ParticipantId,i.DisplayName,i.ClientId,i.IdentityVerifiedAtUtc,CASE WHEN r.Status='CONFIRMED' AND NOT EXISTS(SELECT 1 FROM dbo.TblinvServHead h WHERE h.invID=r.InvoiceId AND h.invType=N'مبيعات' AND h.ClientID=i.ClientId AND ISNULL(h.isActive,N'no')=N'no' AND h.GrandTotal>0 AND h.PayDue=0 AND i.IdentityVerifiedAtUtc IS NOT NULL) THEN 'REVIEW' ELSE r.Status END Status,
 CASE WHEN EXISTS(SELECT 1 FROM dbo.TblinvServHead h WHERE h.ClientID=i.ClientId AND h.invType=N'مبيعات' AND ISNULL(h.isActive,N'no')=N'no') THEN 1 ELSE 0 END HasSale
 FROM dbo.CutOfferReferral r JOIN dbo.CutOfferParticipant p ON p.TenantId=r.TenantId AND p.CampaignId=r.CampaignId AND p.ParticipantId=r.InviterId
 JOIN dbo.CutOfferParticipant i ON i.TenantId=r.TenantId AND i.CampaignId=r.CampaignId AND i.ParticipantId=r.InviteeId
 JOIN dbo.CutOfferCampaign c ON c.TenantId=r.TenantId AND c.CampaignId=r.CampaignId
 WHERE r.TenantId=@tenant AND c.Code=@campaign AND p.ReferralCode=@code ORDER BY r.CreatedAtUtc,i.ParticipantId;
 SELECT COUNT(DISTINCT CASE WHEN r.Status='CONFIRMED' AND i.IdentityVerifiedAtUtc IS NOT NULL AND h.invID IS NOT NULL THEN i.ClientId END) Confirmed,
 COUNT(CASE WHEN r.Status='PENDING' THEN 1 END) Pending,COUNT(*) Total
 FROM dbo.CutOfferReferral r JOIN dbo.CutOfferParticipant p ON p.TenantId=r.TenantId AND p.CampaignId=r.CampaignId AND p.ParticipantId=r.InviterId
 JOIN dbo.CutOfferParticipant i ON i.TenantId=r.TenantId AND i.CampaignId=r.CampaignId AND i.ParticipantId=r.InviteeId
 JOIN dbo.CutOfferCampaign c ON c.TenantId=r.TenantId AND c.CampaignId=r.CampaignId
 LEFT JOIN dbo.TblinvServHead h ON h.invID=r.InvoiceId AND h.invType=N'مبيعات' AND h.ClientID=i.ClientId AND ISNULL(h.isActive,N'no')=N'no' AND h.GrandTotal>0 AND h.PayDue=0
 WHERE r.TenantId=@tenant AND c.Code=@campaign AND p.ReferralCode=@code;
 `);
 const sets=r.recordsets as unknown as Array<Array<Record<string,unknown>>>;
 if(!sets[0]?.[0])return reply({ok:false,code:'NOT_FOUND'},404);
 return reply({ok:true,owner:sets[0][0],friends:sets[1],counts:sets[2][0],sequentialOnly:true});
 }catch{return reply({ok:false,code:'CAMPAIGN_UNAVAILABLE'},503);}
}
