import 'server-only';
import { getPool, sql } from '@/lib/db';
import { CUT_CLUB_MOMENT_TEMPLATE_KEY, sendTemplateMessage } from '@/modules/messaging';
import type { GrantedTreeAward, TreeSyncResult } from '@/lib/referrals/tree/treeEngine';
import { cutClubGemsEnabled, readClientGems, resolveTiers, type LoyaltyTierRow } from '../gems';
import { buildMomentMessage, tierUpLine, type MomentMilestone } from './momentText';
import { readEffectiveWhatsAppControls } from '../whatsappControls';
import type { WhatsAppControls } from '../whatsappControlsModel';

/** Server flag (emergency stop): CUT_CLUB_MOMENTS_WHATSAPP_ENABLED=true (cut-club-moments-whatsapp.yml). Each moment also has its admin switch in /admin/cut-club/whatsapp. */
export function cutClubMomentsEnabled(): boolean {
  return process.env.CUT_CLUB_MOMENTS_WHATSAPP_ENABLED === 'true';
}

type MomentKinds = Pick<WhatsAppControls, 'friendFirstVisit' | 'friendCameBack' | 'milestone' | 'tierUp'>;
const ALL_KINDS: MomentKinds = { friendFirstVisit: true, friendCameBack: true, milestone: true, tierUp: true };

type Db = { request(): InstanceType<typeof sql.Request> };
const validId = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) > 0;

/** The tier the customer sees today (the higher of the coin tier and the gem tier while gems are on). */
export async function readShownTierName(clientId: number, db?: Db): Promise<string | null> {
  const pool = db ?? (await getPool());
  const r = await pool.request().input('mClient', sql.Int, clientId).query<{ TenantId: string; TierNameAr: string | null; TierNameEn: string | null }>(`
    SELECT TOP (2) c.TenantId, t.TierNameAr, t.TierNameEn
    FROM dbo.TblClient c
    LEFT JOIN dbo.TblClientLoyalty cl ON cl.ClientID = c.ClientID AND cl.IsActive = 1
    LEFT JOIN dbo.TblLoyaltyTier t ON t.TierID = cl.TierID
    WHERE c.ClientID = @mClient`);
  if (r.recordset.length !== 1) return null;
  const row = r.recordset[0];
  if (cutClubGemsEnabled()) {
    const g = await readClientGems({ tenantId: String(row.TenantId), clientId, db: pool });
    return g?.effectiveTierName ?? null;
  }
  return row.TierNameAr || row.TierNameEn || null;
}

/** The receipt's tier line, when this visit's coins raised the tier the customer sees. */
export function receiptTierUpLine(before: string | null, after: string | null): string | null {
  if (!before || !after || before.trim() === after.trim()) return null;
  return tierUpLine(after, true);
}

export type PlannedMoment = { clientId: number; tenantId: string; name: string; phone: string; text: string };

type Bucket = { friendFirstVisit?: { coins: number; gems: number }; friendCameBack?: { coins: number }; milestones: MomentMilestone[]; gemsNow: number };

/**
 * What the people who brought the paying customer get told about this invoice, read from what was written:
 * the friend's first paid visit (coins program reward + 1 gem) and the tree rewards this sync paid
 * (friend came back, network milestones). Level-2 and the friend's own return coins are not told here.
 */
export async function planReferrerMoments(invID: number, treeAwards: GrantedTreeAward[], db?: Db, kinds: MomentKinds = ALL_KINDS): Promise<PlannedMoment[]> {
  const pool = db ?? (await getPool());
  const gemsOn = cutClubGemsEnabled();
  const buckets = new Map<number, Bucket>();
  const bucket = (id: number) => {
    const b = buckets.get(id) ?? { milestones: [], gemsNow: 0 };
    buckets.set(id, b);
    return b;
  };

  const first = await pool.request().input('mInv', sql.Int, invID).query<{ ReferrerClientID: number; Coins: number | null }>(`
    SELECT c.ReferrerClientID,
      (SELECT SUM(l.PointsDelta) FROM dbo.TblLoyaltyPointLedger l
        WHERE l.ClientID = c.ReferrerClientID AND l.SourceInvID = @mInv AND l.SourceInvType = N'مبيعات'
          AND l.MovementType = N'REFERRAL_BONUS') AS Coins
    FROM dbo.TblReferralVisitClaim c
    WHERE c.FirstPaidInvID = @mInv AND c.FirstPaidInvType = N'مبيعات' AND c.Status = N'APPLIED'`);
  for (const row of first.recordset) {
    const id = Number(row.ReferrerClientID);
    if (!validId(id)) continue;
    const coins = Math.max(0, Math.trunc(Number(row.Coins ?? 0)));
    const gems = gemsOn ? 1 : 0;
    if (coins || gems) {
      // Gems are counted even when this moment's switch is off, so a tier it raised is still seen.
      const b = bucket(id);
      if (kinds.friendFirstVisit) b.friendFirstVisit = { coins: (b.friendFirstVisit?.coins ?? 0) + coins, gems: (b.friendFirstVisit?.gems ?? 0) + gems };
      b.gemsNow += gems;
    }
  }
  for (const a of treeAwards) {
    if (!validId(a.beneficiary)) continue;
    if (a.kind === 'SECOND_VISIT_REFERRER' && a.coins > 0) {
      if (!kinds.friendCameBack) continue;
      const b = bucket(a.beneficiary);
      b.friendCameBack = { coins: (b.friendCameBack?.coins ?? 0) + a.coins };
    } else if (a.kind === 'MILESTONE' && a.milestoneSize) {
      const b = bucket(a.beneficiary);
      if (kinds.milestone) b.milestones.push({ size: a.milestoneSize, coins: a.coins, gems: a.gems, titleAr: a.titleAr });
      b.gemsNow += gemsOn ? a.gems : 0;
    }
  }
  if (!buckets.size) return [];

  const tiers = await pool.request().query<LoyaltyTierRow>(
    'SELECT TierID,TierCode,TierNameAr,TierNameEn,SortOrder,MinLifetimePoints FROM dbo.TblLoyaltyTier WHERE IsActive=1');
  const out: PlannedMoment[] = [];
  for (const [clientId, b] of buckets) {
    const r = await pool.request().input('mClient', sql.Int, clientId).query<{ TenantId: string; Name: string | null; Mobile: string | null; Phone: string | null; PointsBalance: number | null; TierID: number | null }>(`
      SELECT TOP (2) c.TenantId, c.[Name], c.Mobile, c.Phone, cl.PointsBalance, cl.TierID
      FROM dbo.TblClient c
      LEFT JOIN dbo.TblClientLoyalty cl ON cl.ClientID = c.ClientID AND cl.IsActive = 1
      WHERE c.ClientID = @mClient`);
    if (r.recordset.length !== 1) continue;
    const c = r.recordset[0];
    const phone = c.Mobile?.trim() || c.Phone?.trim() || '';
    if (!phone) continue;
    const tenantId = String(c.TenantId);
    let gems: number | null = null;
    let newTierName: string | null = null;
    if (gemsOn && kinds.tierUp) {
      const g = await readClientGems({ tenantId, clientId, db: pool });
      if (g) {
        gems = g.gemsAvailable ?? g.gems;
        const currentTier = c.TierID == null ? null : Number(c.TierID);
        const before = resolveTiers(tiers.recordset, currentTier, Math.max(0, g.gems - b.gemsNow)).effectiveTierName;
        const after = g.effectiveTierName;
        if (after && before && after.trim() !== before.trim()) newTierName = after;
      }
    }
    const balance = c.PointsBalance == null ? null : Math.trunc(Number(c.PointsBalance));
    const text = buildMomentMessage({
      friendFirstVisit: b.friendFirstVisit ?? null,
      friendCameBack: b.friendCameBack ?? null,
      milestones: b.milestones,
      newTierName,
      balance: { coins: Number.isSafeInteger(balance) ? balance : null, gems },
    });
    if (text) out.push({ clientId, tenantId, name: c.Name?.trim() || 'عميل', phone, text });
  }
  return out;
}

/**
 * After a sale: waits for the referral tree's rewards on this invoice, then tells each person who earned
 * something from it, one WhatsApp each. Sale create path only, so each invoice is told once.
 * Never throws; a failure only skips the message.
 */
export async function sendSaleReferrerMoments(input: { invID: number; branchId: number; tree: Promise<TreeSyncResult | null> | null }): Promise<void> {
  try {
    const c = await readEffectiveWhatsAppControls();
    if (!c.friendFirstVisit && !c.friendCameBack && !c.milestone && !c.tierUp) return;
    const tree = input.tree ? await input.tree : null;
    const plans = await planReferrerMoments(input.invID, tree?.awards ?? [], undefined, c);
    for (const p of plans) {
      const result = await sendTemplateMessage({
        templateKey: CUT_CLUB_MOMENT_TEMPLATE_KEY,
        recipient: { phone: p.phone },
        variables: { customerName: p.name, message: p.text },
        metadata: { branchId: input.branchId, invoiceId: input.invID, cutClubMomentClientId: p.clientId },
        context: { branchId: input.branchId, language: 'ar' },
      });
      console.log(`[cut-club-moments] invoice=${input.invID} client=${p.clientId} sent=${result.sent}${result.sent ? '' : ' reason=' + result.reason}`);
    }
  } catch (err) {
    console.log(`[cut-club-moments] invoice=${input.invID} skipped: ${err instanceof Error ? err.message : err}`);
  }
}
