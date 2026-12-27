import type { BenefitCandidate, DiscountSource, PricingContext } from "../types";
import { schoolDiscountAmount, type SchoolConfig, type SchoolKind } from "@/lib/cut-club/schools/schoolRules";

/**
 * CUT CLUB school or university discount in online booking. The member's school
 * level gives a percent; the cap per visit and the floor price per service
 * protect the salon; it goes on ONE service line (singleLine). At the cashier the
 * same rules apply through the school card on the invoice.
 */
export const CUT_CLUB_SCHOOL_SOURCE_ID = "cut-club-school";

export type MemberSchoolDiscount = Readonly<{ schoolId: number; schoolName: string; kind: SchoolKind; percent: number }>;
export type MemberSchoolReader = (input: { tenantId: string; clientId: number }) => Promise<{ discount: MemberSchoolDiscount | null; config: SchoolConfig }>;

export function schoolCandidates(ctx: PricingContext, discount: MemberSchoolDiscount | null, config: SchoolConfig): BenefitCandidate[] {
  if (!discount || discount.percent <= 0) return [];
  const cap = config.kinds[discount.kind].capEgp;
  const out: BenefitCandidate[] = [];
  const seen = new Set<number>();
  for (const line of ctx.lines) {
    if (line.qty !== 1 || seen.has(line.proId)) continue;
    const rule = config.services.find((s) => s.proId === line.proId);
    if (!rule) continue;
    const amount = schoolDiscountAmount({ listPrice: line.listPrice, percent: discount.percent, capEgp: cap, floorPrice: rule.floorPrice });
    if (amount <= 0) continue;
    seen.add(line.proId);
    out.push({
      sourceId: CUT_CLUB_SCHOOL_SOURCE_ID,
      // One ref for every line: the engine puts it on the line where it saves most, once.
      ref: "cut-club-school:" + discount.schoolId + ":" + line.proId,
      kind: "LINE_FIXED_PRICE",
      labelAr: ("خصم " + (discount.kind === "UNIVERSITY" ? "الجامعة" : "المدرسة") + " " + discount.percent + "%").slice(0, 80),
      targetProId: line.proId,
      fixedUnitPrice: Math.round(line.listPrice) - amount,
      priority: 15,
      singleLine: true,
      expiresAt: null,
    });
  }
  // Several services may qualify, but only one gets it: keep the best per cart by sharing one ref.
  if (out.length <= 1) return out;
  const best = out.reduce((a, b) => {
    const save = (c: BenefitCandidate) => (ctx.lines.find((l) => l.proId === c.targetProId)?.listPrice ?? 0) - (c.fixedUnitPrice ?? 0);
    return save(b) > save(a) ? b : a;
  });
  return [best];
}

export function cutClubSchoolSource(read: MemberSchoolReader): DiscountSource {
  return {
    id: CUT_CLUB_SCHOOL_SOURCE_ID,
    async collect(ctx: PricingContext) {
      if (!ctx.clientId || ctx.lines.length === 0) return [];
      const { discount, config } = await read({ tenantId: ctx.tenantId, clientId: ctx.clientId });
      return schoolCandidates(ctx, discount, config);
    },
  };
}
