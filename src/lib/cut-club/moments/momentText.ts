/**
 * CUT CLUB WhatsApp moments (owner pick 2026-12-27: moments 1-4 of the plan):
 * 1 friend paid a first visit with your code, 2 friend came back, 3 new tier, 4 network milestone.
 * Pure text, no SQL. Everything that happened for one customer on one invoice goes in one message.
 */
export type MomentMilestone = { size: number; coins: number; gems: number; titleAr: string | null };
export type MomentEvents = {
  friendFirstVisit?: { coins: number; gems: number } | null;
  friendCameBack?: { coins: number } | null;
  milestones?: MomentMilestone[];
  /** The tier the customer now sees, only when it went up with these rewards. */
  newTierName?: string | null;
  balance?: { coins: number | null; gems: number | null } | null;
};

const count = (n: unknown): number => {
  const x = Number(n);
  return Number.isSafeInteger(x) && x > 0 ? x : 0;
};

/** Arabic counted noun for gems: 1 جوهرة, 2 جوهرتين, 3-10 جواهر, 11+ جوهرة. */
export function gemsLabel(n: number): string {
  if (n === 1) return 'جوهرة';
  if (n === 2) return 'جوهرتين';
  if (n >= 3 && n <= 10) return `${n} جواهر`;
  return `${n} جوهرة`;
}

function rewards(coins: number, gems: number): string | null {
  const parts = [coins > 0 ? `${coins} كوين` : null, gems > 0 ? `💎 ${gemsLabel(gems)}` : null].filter(Boolean);
  return parts.length ? parts.join(' و') : null;
}

const peopleLabel = (n: number) => (n >= 3 && n <= 10 ? `${n} أشخاص` : `${n} شخص`);

/** The tier line: «👑 مبروك، بقيت Silver في CUT CLUB» (with «و» when it follows another line). */
export function tierUpLine(name: string, follows: boolean): string {
  return `👑 ${follows ? 'ومبروك' : 'مبروك'}، بقيت ${name.trim()} في CUT CLUB`;
}

/** Null when nothing worth telling happened. */
export function buildMomentMessage(e: MomentEvents): string | null {
  const lines: string[] = [];
  if (e.friendFirstVisit) {
    const r = rewards(count(e.friendFirstVisit.coins), count(e.friendFirstVisit.gems));
    if (r) lines.push(`🔥 صاحبك جه CUT بكودك! نزلك ${r}`);
  }
  const back = count(e.friendCameBack?.coins);
  if (back) lines.push(`👊 صاحبك رجع زيارة تانية، نزلك ${back} كوين كمان`);
  for (const m of [...(e.milestones ?? [])].sort((a, b) => a.size - b.size)) {
    const size = count(m.size);
    if (!size) continue;
    const title = m.titleAr?.trim() || null;
    const r = rewards(count(m.coins), count(m.gems));
    const tail = [title ? `بقيت ${title}` : null, r ? `خدت ${r}` : null].filter(Boolean).join(' و');
    lines.push(`🏆 شبكتك وصلت ${peopleLabel(size)}!${tail ? ' ' + tail : ''}`);
  }
  const tier = e.newTierName?.trim();
  if (tier) lines.push(tierUpLine(tier, lines.length > 0));
  if (!lines.length) return null;
  const coins = e.balance?.coins;
  const gems = e.balance?.gems;
  if (coins != null && Number.isSafeInteger(coins) && coins >= 0) {
    const g = gems != null && Number.isSafeInteger(gems) && gems > 0 ? ` و💎 ${gemsLabel(gems)}` : '';
    lines.push(`💰 رصيدك دلوقتي ${coins} كوين${g}`);
  }
  return lines.join('\n');
}
