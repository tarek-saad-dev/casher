/**
 * CUT STORE first drafts (owner's yes 2026-12-28: "جهّزها"). One DRAFT listing per active retail
 * product, written from what the cashier holds: name, brand, price (the cashier price), image and the
 * size in the name. Wording is short and neutral on purpose: the owner reviews and edits before
 * anything is published. Pure: no database.
 */
import type { CategoryKey } from './model';

export type CashierProduct = { proId: number; name: string; brand: string | null; catName: string | null; imageUrl: string | null; price: number };
type Curated = { slug: string; titleEn: string; categoryKey: CategoryKey; subtitleAr: string; howToUseAr?: string };

/** Hand-written per product, from the product's own name. No claims beyond what the name says. */
export const CURATED: Record<number, Curated> = {
  2105: { slug: 'lord-every-man-shampoo', titleEn: 'Lord Every Man Shampoo', categoryKey: 'hair-care', subtitleAr: 'شامبو للرجال للاستخدام اليومي', howToUseAr: 'على الشعر المبلول، دلّك لحد ما يعمل رغوة واشطفه كويس.' },
  2104: { slug: 'lord-men-care-shower-gel', titleEn: 'Lord Men Care Shower Gel', categoryKey: 'body', subtitleAr: 'شاور جيل للرجال', howToUseAr: 'على جسم مبلول أو ليفة، واشطفه بالمية.' },
  2096: { slug: 'lord-nebty-blades-4', titleEn: 'Lord Nebty Replacement Blades (4)', categoryKey: 'shaving', subtitleAr: '4 شفرات ثلاثية بديلة لماكينة نبتي' },
  2094: { slug: 'lord-horse-blades-4', titleEn: 'Lord Horse Replacement Blades (4)', categoryKey: 'shaving', subtitleAr: '4 شفرات خماسية بديلة لماكينة هورس' },
  2098: { slug: 'lord-triple-true-blade-white', titleEn: 'Lord Triple True Blade 6+2 (White)', categoryKey: 'shaving', subtitleAr: 'كارت 6+2 ماكينة حلاقة، أبيض' },
  2097: { slug: 'lord-triple-true-blade-red', titleEn: 'Lord Triple True Blade 6+2 (Red)', categoryKey: 'shaving', subtitleAr: 'كارت 6+2 ماكينة حلاقة، أحمر' },
  2106: { slug: 'lord-men-hair-cream', titleEn: 'Lord Men Hair Cream', categoryKey: 'styling', subtitleAr: 'كريم شعر للرجال', howToUseAr: 'كمية صغيرة على الشعر وفرّدها بصوابعك.' },
  2102: { slug: 'lord-shaving-foam', titleEn: 'Lord Shaving Foam', categoryKey: 'shaving', subtitleAr: 'فوم حلاقة', howToUseAr: 'رجّ العلبة، وحط الفوم على وش مبلول قبل الحلاقة.' },
  2099: { slug: 'lord-blue-sky-triple-15-5', titleEn: 'Lord Blue Sky Triple 15+5', categoryKey: 'shaving', subtitleAr: 'كيس ماكينات 15+5 بشريط مرطب' },
  2100: { slug: 'lord-fixed-10', titleEn: 'Lord Fixed Razors (10)', categoryKey: 'shaving', subtitleAr: 'كيس 10 ماكينات بشريط مرطب' },
  2101: { slug: 'lord-hand-rider-10-4', titleEn: 'Lord Hand Rider 10+4', categoryKey: 'shaving', subtitleAr: 'كيس ماكينات 10+4 بشريط مرطب' },
  2103: { slug: 'lord-cool-after-shave-gel', titleEn: 'Lord Cool After Shave Gel', categoryKey: 'shaving', subtitleAr: 'جل بعد الحلاقة للرجال', howToUseAr: 'بعد الحلاقة على جلد نضيف وناشف.' },
  2108: { slug: 'locken-conditioner', titleEn: 'Locken Conditioner', categoryKey: 'hair-care', subtitleAr: 'بلسم شعر', howToUseAr: 'بعد الشامبو على أطراف الشعر، سيبه دقيقتين واشطفه.' },
  2111: { slug: 'locken-hair-gel', titleEn: 'Locken Hair Gel', categoryKey: 'styling', subtitleAr: 'جل شعر', howToUseAr: 'على شعر نضيف، وشكّله زي ما تحب.' },
  2107: { slug: 'locken-shampoo', titleEn: 'Locken Shampoo', categoryKey: 'hair-care', subtitleAr: 'شامبو شعر', howToUseAr: 'على الشعر المبلول، دلّك لحد ما يعمل رغوة واشطفه كويس.' },
  2109: { slug: 'locken-hair-root-activator', titleEn: 'Locken Hair Root Activator', categoryKey: 'hair-care', subtitleAr: 'منشط بصيلات الشعر' },
  2095: { slug: 'lord-nebty-razor', titleEn: 'Lord Nebty Razor', categoryKey: 'shaving', subtitleAr: 'ماكينة 3 شفرات بمقبض و4 شفرات بديلة' },
  2093: { slug: 'lord-horse-razor', titleEn: 'Lord Horse Razor', categoryKey: 'shaving', subtitleAr: 'ماكينة 5 شفرات بمقبض و2 شفرة بديلة وشفرة تحديد' },
  33: { slug: 'blob-curly-cream', titleEn: 'Blob Curly Cream', categoryKey: 'styling', subtitleAr: 'كريم للشعر الكيرلي' },
  2123: { slug: 'go-beard-growth-serum', titleEn: 'Go Beard Growth Serum', categoryKey: 'beard', subtitleAr: 'سيرم للدقن' },
  2112: { slug: 'onix-leave-in-conditioner-spray', titleEn: 'ONIX Leave-in Conditioner Spray', categoryKey: 'hair-care', subtitleAr: 'بلسم ليف إن بخاخ، من غير شطف', howToUseAr: 'رشّه على شعر مبلول أو ناشف ومتشطفوش.' },
  26: { slug: 'onix-conditioner', titleEn: 'ONIX Conditioner', categoryKey: 'hair-care', subtitleAr: 'بلسم شعر' },
  2119: { slug: 'onix-argan-conditioner', titleEn: 'ONIX Argan Conditioner', categoryKey: 'hair-care', subtitleAr: 'بلسم بالأرجان' },
  2115: { slug: 'onix-caviar-conditioner', titleEn: 'ONIX Caviar Conditioner', categoryKey: 'hair-care', subtitleAr: 'بلسم بالكافيار' },
  27: { slug: 'onix-hair-mask', titleEn: 'ONIX Hair Mask', categoryKey: 'hair-care', subtitleAr: 'حمام كريم للشعر' },
  2122: { slug: 'onix-argan-hair-mask', titleEn: 'ONIX Argan Hair Mask', categoryKey: 'hair-care', subtitleAr: 'حمام كريم بالأرجان' },
  2118: { slug: 'onix-caviar-hair-mask', titleEn: 'ONIX Caviar Hair Mask', categoryKey: 'hair-care', subtitleAr: 'حمام كريم بالكافيار' },
  2121: { slug: 'onix-argan-serum', titleEn: 'ONIX Argan Serum', categoryKey: 'hair-care', subtitleAr: 'سيرم شعر بالأرجان' },
  2117: { slug: 'onix-caviar-serum', titleEn: 'ONIX Caviar Serum', categoryKey: 'hair-care', subtitleAr: 'سيرم شعر بالكافيار' },
  25: { slug: 'onix-shampoo', titleEn: 'ONIX Shampoo', categoryKey: 'hair-care', subtitleAr: 'شامبو شعر' },
  2120: { slug: 'onix-argan-shampoo', titleEn: 'ONIX Argan Shampoo', categoryKey: 'hair-care', subtitleAr: 'شامبو بالأرجان' },
  2116: { slug: 'onix-caviar-shampoo', titleEn: 'ONIX Caviar Shampoo', categoryKey: 'hair-care', subtitleAr: 'شامبو بالكافيار' },
};

const CATEGORY_FROM_NAME: Array<[RegExp, CategoryKey]> = [
  [/دقن|لحية/, 'beard'], [/حلاق|شفر|ماكينة|فوم/, 'shaving'], [/شاور|جسم/, 'body'],
  [/جل|كريم شعر|واكس|ستايل|كلاي/, 'styling'], [/شامبو|بلسم|سيرم|حمام كريم|شعر/, 'hair-care'],
];
const BRAND_SLUG: Record<string, string> = { lord: 'lord', onix: 'onix', go: 'go' };

/** "400 مللي" / "200 مل" in a product name, as the size label and millilitres. */
export function sizeFromName(name: string): { label: string; ml: number } | null {
  const m = name.match(/(\d+(?:\.\d+)?)\s*(?:مللي|مل|ml)(?!\p{L})/iu);
  if (!m) return null;
  const ml = Number(m[1]);
  return ml > 0 ? { label: `${m[1]} مل`, ml } : null;
}

/** The title without the size, since the size shows on its own. */
export const titleWithoutSize = (name: string) => name.replace(/\s*\d+(?:\.\d+)?\s*(?:مللي|مل|ml)(?!\p{L})/iu, '').replace(/\s{2,}/g, ' ').trim();

export function buildDraftListing(p: CashierProduct, sortOrder: number) {
  const c = CURATED[p.proId];
  const size = sizeFromName(p.name);
  const brandKey = (p.brand ?? '').trim().toLowerCase();
  const categoryKey: CategoryKey = c?.categoryKey ?? CATEGORY_FROM_NAME.find(([re]) => re.test(p.name))?.[1] ?? 'hair-care';
  const slug = c?.slug ?? `${BRAND_SLUG[brandKey] ?? 'cut'}-product-${p.proId}`;
  const image = p.imageUrl && /^https:\/\//.test(p.imageUrl.trim()) ? p.imageUrl.trim() : null;
  const titleAr = titleWithoutSize(p.name).slice(0, 200);
  return {
    slug, titleAr, titleEn: c?.titleEn ?? null, subtitleAr: c?.subtitleAr ?? null, brand: p.brand?.trim() || null, categoryKey,
    howToUseAr: c?.howToUseAr ?? null, status: 'DRAFT' as const, sortOrder,
    variants: [{ proId: p.proId, sizeLabelAr: size?.label ?? null, sizeMl: size?.ml ?? null, isDefault: true, isSellableOnline: true, maxPerOrder: 5 }],
    media: image ? [{ kind: 'IMAGE' as const, url: image, altAr: titleAr, altEn: c?.titleEn ?? null }] : [],
  };
}
