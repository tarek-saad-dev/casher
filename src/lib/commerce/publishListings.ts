/**
 * CUT STORE launch (owner, 2026-12-29 01:53Z: "المتجر اطلقه على طول وحط فيه المنتجات بتاعتنا"):
 * turns the DRAFT store pages into PUBLISHED ones, keeping everything the page holds, with a few
 * tidy-ups from the cashier's own data: a short title where the cashier name is a sentence, and the
 * ONIX brand on the three ONIX products whose cashier name has no brand (their cashier category is
 * «منتجات اونكس»). Prices always come from the cashier and are never touched here. Pure: no database.
 */
type Rec = Record<string, unknown>;

/** Short titles for the four long cashier names. The detail stays in the subtitle. */
export const LAUNCH_TITLES: Record<number, { titleAr: string; brand?: string }> = {
  2096: { titleAr: 'شفرات لورد نبتي البديلة (4)' },
  2094: { titleAr: 'شفرات لورد هورس البديلة (4)' },
  2095: { titleAr: 'ماكينة حلاقة لورد نبتي' },
  2093: { titleAr: 'ماكينة حلاقة لورد هورس' },
  25: { titleAr: 'شامبو أونيكس', brand: 'ONIX' },
  26: { titleAr: 'بلسم أونيكس', brand: 'ONIX' },
  27: { titleAr: 'حمام كريم أونيكس', brand: 'ONIX' },
};

const str = (v: unknown) => (v == null || v === '' ? null : String(v));
const num = (v: unknown) => (v == null || v === '' ? null : Number(v));

/** The admin API body that saves this page again as PUBLISHED, from what readListing returns. */
export function publishInputFromRecord(rec: { listing: Rec; variants: Rec[]; media: Rec[] }) {
  const l = rec.listing;
  const variants = rec.variants.filter((v) => Boolean(v.IsSellableOnline)).map((v, i) => ({
    proId: Number(v.ProID), sizeLabelAr: str(v.SizeLabelAr), sizeLabelEn: str(v.SizeLabelEn), sizeMl: num(v.SizeMl),
    compareAtPrice: num(v.CompareAtPrice), isDefault: Boolean(v.IsDefault), isSellableOnline: true,
    maxPerOrder: Number(v.MaxPerOrder ?? 5) || 5, sortOrder: Number(v.SortOrder ?? i) || i,
  }));
  const fix = variants.length === 1 ? LAUNCH_TITLES[variants[0].proId] : undefined;
  return {
    slug: String(l.Slug), titleAr: fix?.titleAr ?? String(l.TitleAr), titleEn: str(l.TitleEn), subtitleAr: str(l.SubtitleAr), subtitleEn: str(l.SubtitleEn),
    descriptionAr: str(l.DescriptionAr), descriptionEn: str(l.DescriptionEn), howToUseAr: str(l.HowToUseAr), howToUseEn: str(l.HowToUseEn),
    brand: str(l.Brand) ?? fix?.brand ?? null, categoryKey: String(l.CategoryKey), holdLevel: num(l.HoldLevel), shineLevel: num(l.ShineLevel),
    washEase: num(l.WashEase), finishKey: str(l.FinishKey), hairTypes: str(l.HairTypes), suitsAr: str(l.SuitsAr), notForAr: str(l.NotForAr),
    sortOrder: Number(l.SortOrder ?? 0) || 0, status: 'PUBLISHED' as const, variants,
    media: rec.media.map((m) => ({ kind: m.Kind === 'VIDEO' ? 'VIDEO' as const : 'IMAGE' as const, url: String(m.Url), altAr: fix?.titleAr ?? str(m.AltAr), altEn: str(m.AltEn) })),
  };
}
