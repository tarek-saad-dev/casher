import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({ getPool: vi.fn(), sql: {} }));
import { parseListingInput } from '../admin.service';
import { publishInputFromRecord } from '../publishListings';

const listing = (over: Record<string, unknown> = {}) => ({
  Slug: 'lord-horse-razor', TitleAr: 'ماكينة حلاقة لورد هورس للرجال 5 شفرات مع مقبض', TitleEn: 'Lord Horse Razor', SubtitleAr: 'ماكينة 5 شفرات',
  SubtitleEn: null, DescriptionAr: null, DescriptionEn: null, HowToUseAr: null, HowToUseEn: null, Brand: 'Lord', CategoryKey: 'shaving',
  HoldLevel: null, ShineLevel: null, WashEase: null, FinishKey: null, HairTypes: null, SuitsAr: null, NotForAr: null, SortOrder: 170, Status: 'DRAFT', ...over,
});

describe('publishInputFromRecord', () => {
  it('publishes the page as it is, with the short title, and passes the admin checks', () => {
    const body = publishInputFromRecord({
      listing: listing(),
      variants: [{ ProID: 2093, SizeLabelAr: null, SizeLabelEn: null, SizeMl: null, CompareAtPrice: null, IsDefault: true, IsSellableOnline: true, MaxPerOrder: 5, SortOrder: 0 }],
      media: [{ Kind: 'IMAGE', Url: 'https://res.cloudinary.com/x/horse.jpg', AltAr: 'قديم', AltEn: null }],
    });
    const parsed = parseListingInput(body);
    expect(parsed.status).toBe('PUBLISHED');
    expect(parsed.titleAr).toBe('ماكينة حلاقة لورد هورس');
    expect(parsed.slug).toBe('lord-horse-razor');
    expect(parsed.sortOrder).toBe(170);
    expect(parsed.variants).toEqual([expect.objectContaining({ proId: 2093, isDefault: true, maxPerOrder: 5 })]);
    expect(parsed.media).toEqual([{ kind: 'IMAGE', url: 'https://res.cloudinary.com/x/horse.jpg', altAr: 'ماكينة حلاقة لورد هورس', altEn: null }]);
  });

  it('adds ONIX only where the page has no brand, and keeps a page that already has one', () => {
    const v = [{ ProID: 27, IsSellableOnline: true, IsDefault: true, MaxPerOrder: 5 }];
    expect(publishInputFromRecord({ listing: listing({ Slug: 'onix-hair-mask', TitleAr: 'حمام كريم', Brand: null, CategoryKey: 'hair-care' }), variants: v, media: [] }))
      .toMatchObject({ titleAr: 'حمام كريم أونيكس', brand: 'ONIX', media: [] });
    expect(publishInputFromRecord({ listing: listing({ Slug: 'onix-hair-mask', TitleAr: 'حمام كريم', Brand: 'Other', CategoryKey: 'hair-care' }), variants: v, media: [] }).brand).toBe('Other');
  });

  it('keeps sizes and drops a size that no longer sells online', () => {
    const body = publishInputFromRecord({
      listing: listing({ Slug: 'locken-shampoo', TitleAr: 'لوكن شامبو', CategoryKey: 'hair-care' }),
      variants: [
        { ProID: 2107, SizeLabelAr: '400 مل', SizeMl: 400, IsDefault: true, IsSellableOnline: true, MaxPerOrder: 3, SortOrder: 0 },
        { ProID: 9999, SizeLabelAr: '100 مل', SizeMl: 100, IsDefault: false, IsSellableOnline: false, MaxPerOrder: 5, SortOrder: 1 },
      ],
      media: [],
    });
    expect(body.titleAr).toBe('لوكن شامبو');
    expect(parseListingInput(body).variants).toEqual([expect.objectContaining({ proId: 2107, sizeLabelAr: '400 مل', sizeMl: 400, maxPerOrder: 3 })]);
  });
});
