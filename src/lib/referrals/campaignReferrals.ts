import 'server-only';
import { randomBytes } from 'node:crypto';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';

type CampaignScope = { tenantId: string; campaignId: string };

function campaignRequest(tx: Transaction, scope: CampaignScope) {
  return new sql.Request(tx)
    .input('tenant', sql.UniqueIdentifier, scope.tenantId)
    .input('campaign', sql.UniqueIdentifier, scope.campaignId);
}

export function createCampaignReferralCode() {
  return 'CUT-' + randomBytes(8).toString('hex').toUpperCase();
}

// Callers own the transaction and enforce campaign eligibility and identity.
export async function findCampaignInviter(tx: Transaction, scope: CampaignScope, code: string, phone: string) {
  const inviter = await campaignRequest(tx, scope)
    .input('referral', sql.VarChar(32), code)
    .input('phone', sql.VarChar(16), phone)
    .query<{ ParticipantId: string }>(`
      SELECT p.ParticipantId FROM dbo.CutOfferParticipant p WITH (UPDLOCK,HOLDLOCK)
      WHERE p.TenantId=@tenant AND p.CampaignId=@campaign AND p.ReferralCode=@referral AND p.PhoneNormalized<>@phone
      AND NOT EXISTS(SELECT 1 FROM dbo.CutOfferRedemption d WITH(UPDLOCK,HOLDLOCK)
        WHERE d.TenantId=p.TenantId AND d.CampaignId=p.CampaignId AND d.ParticipantId=p.ParticipantId)
    `);
  return inviter.recordset[0]?.ParticipantId;
}

export async function recordCampaignReferral(tx: Transaction, scope: CampaignScope, participantId: string, inviterId: string) {
  await campaignRequest(tx, scope)
    .input('participant', sql.UniqueIdentifier, participantId)
    .input('inviter', sql.UniqueIdentifier, inviterId)
    .query(`
      INSERT dbo.CutOfferReferral(TenantId,CampaignId,InviteeId,InviterId)
      VALUES(@tenant,@campaign,@participant,@inviter)
    `);
}

export async function listConfirmedCampaignReferralClients(tx: Transaction, scope: CampaignScope, participantId: string) {
  const refs = await campaignRequest(tx, scope)
    .input('participant', sql.UniqueIdentifier, participantId)
    .query<{ ClientId: number }>(`
      SELECT DISTINCT i.ClientId FROM dbo.CutOfferReferral r WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.CutOfferParticipant i ON i.TenantId=r.TenantId AND i.CampaignId=r.CampaignId AND i.ParticipantId=r.InviteeId
      JOIN dbo.TblinvServHead h WITH(HOLDLOCK) ON h.invID=r.InvoiceId AND h.invType=N'مبيعات' AND h.ClientID=i.ClientId
      WHERE r.TenantId=@tenant AND r.CampaignId=@campaign AND r.InviterId=@participant AND r.Status='CONFIRMED'
      AND i.IdentityVerifiedAtUtc IS NOT NULL AND ISNULL(h.isActive,N'no')=N'no' AND h.GrandTotal>0 AND h.PayDue=0
    `);
  return refs.recordset.map(row => row.ClientId);
}

export async function findCampaignReferralBetweenClients(
  tx: Transaction, tenantId: string, campaignCode: string, inviterClientId: number,
  inviteeClientId: number, status: 'PENDING' | 'CONFIRMED',
) {
  const result = await new sql.Request(tx)
    .input('tenant', sql.UniqueIdentifier, tenantId)
    .input('code', sql.VarChar(48), campaignCode)
    .input('owner', sql.Int, inviterClientId)
    .input('friend', sql.Int, inviteeClientId)
    .input('status', sql.VarChar(12), status)
    .query<{ InvoiceId: number | null }>(`
      SELECT r.InvoiceId FROM dbo.CutOfferReferral r WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.CutOfferCampaign c WITH(HOLDLOCK) ON c.TenantId=r.TenantId AND c.CampaignId=r.CampaignId
      JOIN dbo.CutOfferParticipant p WITH(UPDLOCK,HOLDLOCK) ON p.TenantId=r.TenantId AND p.CampaignId=r.CampaignId AND p.ParticipantId=r.InviterId
      JOIN dbo.CutOfferParticipant i WITH(UPDLOCK,HOLDLOCK) ON i.TenantId=r.TenantId AND i.CampaignId=r.CampaignId AND i.ParticipantId=r.InviteeId
      WHERE r.TenantId=@tenant AND c.Code=@code AND c.Status='ACTIVE' AND c.StartsAtUtc<=SYSUTCDATETIME() AND c.EndsAtUtc>SYSUTCDATETIME()
      AND p.ClientId=@owner AND i.ClientId=@friend AND p.IdentityVerifiedAtUtc IS NOT NULL AND i.IdentityVerifiedAtUtc IS NOT NULL AND r.Status=@status
    `);
  return result.recordset;
}

export async function findPendingCampaignReferral(tx: Transaction, tenantId: string, campaignCode: string, clientId: number) {
  const result = await new sql.Request(tx)
    .input('tenant', sql.UniqueIdentifier, tenantId)
    .input('code', sql.VarChar(48), campaignCode)
    .input('client', sql.Int, clientId)
    .query<{ CampaignId: string; InviteeId: string; PhoneNormalized: string }>(`
      SELECT r.CampaignId,r.InviteeId,p.PhoneNormalized
      FROM dbo.CutOfferReferral r WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.CutOfferCampaign c ON c.TenantId=r.TenantId AND c.CampaignId=r.CampaignId
      JOIN dbo.CutOfferParticipant p WITH(HOLDLOCK) ON p.TenantId=r.TenantId AND p.CampaignId=r.CampaignId AND p.ParticipantId=r.InviteeId
      WHERE r.TenantId=@tenant AND c.Code=@code AND c.Status='ACTIVE' AND c.StartsAtUtc<=SYSUTCDATETIME()
        AND c.EndsAtUtc>SYSUTCDATETIME() AND p.ClientId=@client AND p.IdentityVerifiedAtUtc IS NOT NULL AND r.Status='PENDING'
    `);
  return result.recordset[0];
}

export async function confirmCampaignReferral(tx: Transaction, scope: CampaignScope, inviteeId: string, invoiceId: number) {
  const updated = await campaignRequest(tx, scope)
    .input('invitee', sql.UniqueIdentifier, inviteeId)
    .input('invoice', sql.Int, invoiceId)
    .query(`
      UPDATE dbo.CutOfferReferral SET Status='CONFIRMED',InvoiceId=@invoice,ConfirmedAtUtc=SYSUTCDATETIME()
      WHERE TenantId=@tenant AND CampaignId=@campaign AND InviteeId=@invitee AND Status='PENDING'
    `);
  return updated.rowsAffected[0] === 1;
}
