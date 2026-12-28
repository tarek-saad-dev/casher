#!/usr/bin/env npx tsx
/**
 * Read only, on the VPS (cut-club-moments-whatsapp.yml action=preview): the CUT CLUB WhatsApp moments
 * (friend used your code, friend came back, new tier, network milestone) rendered for recent real events,
 * with today's balances. The customer's name is replaced with a sample name; no phones or client ids.
 * Also counts the last 7 days, to show how many messages a week this would send. Sends nothing, writes nothing.
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });

const moduleWithLoad = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const originalModuleLoad = moduleWithLoad._load;
moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalModuleLoad.call(moduleWithLoad, request, parent, isMain);
};

type Award = { Kind: string; BeneficiaryClientID: number; Coins: number; Gems: number; TitleAr: string | null; MilestoneSize: number | null; SourceInvID: number | null; CreatedAtUtc: Date };

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  const { renderTemplate } = await import('../../src/modules/messaging/templates/renderTemplate');
  const { CUT_CLUB_MOMENT_DEFAULT_TEMPLATE } = await import('../../src/modules/messaging/templates/catalog');
  const { planReferrerMoments } = await import('../../src/lib/cut-club/moments/saleMoments');
  try {
    const pool = await getPool();
    console.log(`CUT_CLUB_MOMENTS_WHATSAPP_ENABLED=${process.env.CUT_CLUB_MOMENTS_WHATSAPP_ENABLED ?? '(not set, off)'}`);
    console.log(`CUT_CLUB_GEMS_ENABLED=${process.env.CUT_CLUB_GEMS_ENABLED ?? '(not set)'} CUT_CLUB_REFERRAL_TREE_ENABLED=${process.env.CUT_CLUB_REFERRAL_TREE_ENABLED ?? '(not set)'}`);
    const saved = await pool.request().query<{ N: number }>("SELECT COUNT(*) AS N FROM dbo.TblMessageTemplate WHERE TemplateKey=N'cut_club.moment' AND IsActive=1");
    console.log(`Saved moment templates: ${saved.recordset[0]?.N ?? 0} (code default used otherwise)`);

    const week = await pool.request().query<{ FirstVisits: number; CameBack: number; Milestones: number; Referrers: number }>(`
      SELECT
        (SELECT COUNT(*) FROM dbo.TblReferralVisitClaim WHERE Status=N'APPLIED' AND AppliedAtUtc>=DATEADD(DAY,-7,SYSUTCDATETIME())) AS FirstVisits,
        (SELECT COUNT(*) FROM dbo.CutClubReferralTreeAward WHERE Kind=N'SECOND_VISIT_REFERRER' AND Status=N'ACTIVE' AND CreatedAtUtc>=DATEADD(DAY,-7,SYSUTCDATETIME())) AS CameBack,
        (SELECT COUNT(*) FROM dbo.CutClubReferralTreeAward WHERE Kind=N'MILESTONE' AND Status=N'ACTIVE' AND CreatedAtUtc>=DATEADD(DAY,-7,SYSUTCDATETIME())) AS Milestones,
        (SELECT COUNT(DISTINCT ReferrerClientID) FROM dbo.TblReferralVisitClaim WHERE Status=N'APPLIED' AND AppliedAtUtc>=DATEADD(DAY,-7,SYSUTCDATETIME())) AS Referrers`);
    console.log('Last 7 days: ' + JSON.stringify(week.recordset[0]));

    const render = (text: string) => renderTemplate(CUT_CLUB_MOMENT_DEFAULT_TEMPLATE, { customerName: 'أحمد', message: text });
    const show = async (label: string, invID: number, awards: Award[]) => {
      const plans = await planReferrerMoments(invID, awards.map((a) => ({
        kind: a.Kind as 'SECOND_VISIT_REFERRER' | 'MILESTONE', beneficiary: Number(a.BeneficiaryClientID), coins: Number(a.Coins),
        gems: Number(a.Gems), titleAr: a.TitleAr, milestoneSize: a.MilestoneSize == null ? null : Number(a.MilestoneSize),
      })));
      console.log(`=== ${label}: ${plans.length} message(s) ===`);
      for (const p of plans) console.log(render(p.text) + '\n---');
    };

    const firsts = await pool.request().query<{ FirstPaidInvID: number; AppliedAtUtc: Date }>(`
      SELECT TOP (2) FirstPaidInvID, AppliedAtUtc FROM dbo.TblReferralVisitClaim
      WHERE Status=N'APPLIED' AND FirstPaidInvID IS NOT NULL ORDER BY AppliedAtUtc DESC, ClaimID DESC`);
    for (const f of firsts.recordset) await show(`friend's first visit, invoice ${f.FirstPaidInvID} (${new Date(f.AppliedAtUtc).toISOString()})`, Number(f.FirstPaidInvID), []);

    const back = await pool.request().query<Award>(`
      SELECT TOP (1) Kind,BeneficiaryClientID,Coins,Gems,TitleAr,MilestoneSize,SourceInvID,CreatedAtUtc FROM dbo.CutClubReferralTreeAward
      WHERE Kind=N'SECOND_VISIT_REFERRER' AND Status=N'ACTIVE' ORDER BY CreatedAtUtc DESC, AwardID DESC`);
    for (const a of back.recordset) await show(`friend came back, invoice ${a.SourceInvID} (${new Date(a.CreatedAtUtc).toISOString()})`, -1, [a]);
    if (!back.recordset.length) console.log('=== friend came back: none yet ===');

    const ms = await pool.request().query<Award>(`
      SELECT TOP (1) Kind,BeneficiaryClientID,Coins,Gems,TitleAr,MilestoneSize,SourceInvID,CreatedAtUtc FROM dbo.CutClubReferralTreeAward
      WHERE Kind=N'MILESTONE' AND Status=N'ACTIVE' ORDER BY CreatedAtUtc DESC, AwardID DESC`);
    for (const a of ms.recordset) await show(`milestone ${a.MilestoneSize} (${new Date(a.CreatedAtUtc).toISOString()})`, -1, [a]);
    if (!ms.recordset.length) console.log('=== milestone: none yet ===');
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
