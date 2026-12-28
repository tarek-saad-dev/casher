import { describe, expect, it } from 'vitest';
import { buildDraftListing, CURATED, sizeFromName, titleWithoutSize } from '../draftListings';
import { isValidSlug } from '../model';

describe('CUT STORE first drafts', () => {
  it('reads the size from the cashier name and keeps it out of the title', () => {
    expect(sizeFromName('شامبو لورد إفري مان 400 مللي')).toEqual({ label: '400 مل', ml: 400 });
    expect(sizeFromName('أونيكس ليف إن بخاخ بلسم للشعر 200 مل')).toEqual({ label: '200 مل', ml: 200 });
    expect(sizeFromName('كارت 6+2 لورد تريبل ترو بليد أبيض')).toBeNull();
    expect(sizeFromName('كيس لورد ثابت 10 ماكينة بشريط مرطب')).toBeNull();
    expect(titleWithoutSize('لوكن جل شعر 150 مللي')).toBe('لوكن جل شعر');
  });
  it('writes a draft only, at the cashier product, with an https image', () => {
    const d = buildDraftListing({ proId: 2105, name: 'شامبو لورد إفري مان 400 مللي', brand: 'Lord', catName: 'شركة لورد', imageUrl: 'https://res.cloudinary.com/x/a.jpg', price: 225 }, 3);
    expect(d).toMatchObject({ slug: 'lord-every-man-shampoo', titleAr: 'شامبو لورد إفري مان', status: 'DRAFT', categoryKey: 'hair-care', sortOrder: 3 });
    expect(d.variants).toEqual([expect.objectContaining({ proId: 2105, sizeLabelAr: '400 مل', sizeMl: 400, isDefault: true })]);
    expect(d.media).toHaveLength(1);
    expect(buildDraftListing({ proId: 9999, name: 'منتج', brand: null, catName: null, imageUrl: 'http://x/a.jpg', price: 10 }, 0).media).toEqual([]);
  });
  it('gives every hand-written product a valid, unique link', () => {
    const slugs = Object.values(CURATED).map((c) => c.slug);
    expect(slugs.every(isValidSlug)).toBe(true);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(Object.keys(CURATED)).toHaveLength(32);
  });
});
