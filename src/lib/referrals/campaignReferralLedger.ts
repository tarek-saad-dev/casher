import 'server-only';
import { getPool, sql } from '@/lib/db';

const pageSize = 25;

export type CampaignReferralStatus = 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'VOIDED';

export async function readCampaignReferralLedger(tenantId: string, campaignCode: string | null, page: number, status: CampaignReferralStatus | null = null, invoiceId: number | null = null) {
  const result = await (await getPool()).request()
    .input('tenant', sql.UniqueIdentifier, tenantId)
    .input('campaignCode', sql.VarChar(48), campaignCode)
    .input('status', sql.VarChar(12), status)
    .input('invoiceId', sql.Int, invoiceId)
    .input('offset', sql.Int, (page - 1) * pageSize)
    .input('take', sql.Int, pageSize + 1)
    .query<{
      id: string;
      campaign: string;
      inviter: string;
      invitee: string;
      status: 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'VOIDED';
      invoiceId: number | null;
    }>(`
      SELECT r.InviteeId AS id, c.Code AS campaign, p.DisplayName AS inviter,
        i.DisplayName AS invitee, r.Status AS status, r.InvoiceId AS invoiceId
      FROM dbo.CutOfferReferral r
      JOIN dbo.CutOfferCampaign c ON c.TenantId=r.TenantId AND c.CampaignId=r.CampaignId
      JOIN dbo.CutOfferParticipant p ON p.TenantId=r.TenantId AND p.CampaignId=r.CampaignId AND p.ParticipantId=r.InviterId
      JOIN dbo.CutOfferParticipant i ON i.TenantId=r.TenantId AND i.CampaignId=r.CampaignId AND i.ParticipantId=r.InviteeId
      WHERE r.TenantId=@tenant AND (@campaignCode IS NULL OR c.Code=@campaignCode)
        AND (@status IS NULL OR r.Status=@status)
        AND (@invoiceId IS NULL OR r.InvoiceId=@invoiceId)
      ORDER BY r.CreatedAtUtc DESC, r.CampaignId, r.InviteeId
      OFFSET @offset ROWS FETCH NEXT @take ROWS ONLY
    `);
  return { rows: result.recordset.slice(0, pageSize), hasMore: result.recordset.length > pageSize };
}
