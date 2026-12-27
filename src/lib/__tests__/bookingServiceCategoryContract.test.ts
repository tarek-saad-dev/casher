/**
 * Booking Phase 2 — category + catalog assembly contract.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('@/lib/db', () => ({
  getPool: async () => ({
    request: () => ({
      input() {
        return this;
      },
      query: async () => ({ recordset: [] }),
    }),
  }),
  sql: { Int: 0 },
}));

vi.mock('@/lib/migrations/ensureServiceImageUrl', () => ({
  ensureTblProImageUrlColumn: async () => false,
  tblProImageUrlSelect: () => 'CAST(NULL AS NVARCHAR(1000)) AS ImageUrl',
}));

vi.mock('@/lib/migrations/ensureCategorySortOrder', () => ({
  ensureTblCatSortOrderColumn: async () => true,
  tblCatSortOrderSelect: () => 'c.SortOrder',
}));

import { buildPublicServicesCatalog } from '@/lib/booking/publicBookingServices';
import {
  compareCategories,
  compareServices,
  resolveCategoryNames,
  UNCATEGORIZED_CATEGORY_ID,
} from '@/lib/booking/publicBookingServicePolicy';

describe('bookingServiceCategoryContract', () => {
  it('exposes configured recommendation rank independently from measured popularity and eligibility', () => {
    const row={ProName:'Cut',ProNameAr:'قص',SPrice1:200,DurationMinutes:30,isDeleted:0,ProType:'serv',CatID:1,CatName:'Hair Cut',CatType:'serv',SortOrder:10};
    const rows=[
      {...row,ProID:1,BookingRecommendationRank:2,SalesCount:1},
      {...row,ProID:2,ProName:'Other Cut',BookingRecommendationRank:1,SalesCount:0},
      {...row,ProID:3,ProName:'Popular Cut',BookingRecommendationRank:0,SalesCount:99},
      {...row,ProID:4,ProName:'Invalid rank',BookingRecommendationRank:'3',SalesCount:0},
      {...row,ProID:5,ProName:'Retail',ProType:'pro',BookingRecommendationRank:1,SalesCount:100},
      {...row,ProID:6,ProName:'Deleted Cut',isDeleted:1,BookingRecommendationRank:1},
    ];
    const catalog=buildPublicServicesCatalog(rows as unknown as Parameters<typeof buildPublicServicesCatalog>[0],{branchCode:'GLEEM',branchName:'جليم'},'v');
    expect(catalog.services.map(s=>s.serviceId).sort()).toEqual([1,2,3,4]);
    expect(catalog.services.find(s=>s.serviceId===1)).toMatchObject({bookingRecommendationRank:2,price:200,durationMinutes:30});
    expect(catalog.services.find(s=>s.serviceId===2)).toMatchObject({bookingRecommendationRank:1});
    expect(catalog.services.find(s=>s.serviceId===3)).not.toHaveProperty('bookingRecommendationRank');
    expect(catalog.services.find(s=>s.serviceId===4)).not.toHaveProperty('bookingRecommendationRank');
    expect(catalog.mostPopular.services[0]).toMatchObject({serviceId:3,popularityRank:1});
  });

  it('orders categories by sortOrder then Arabic name', () => {
    const a = { sortOrder: 20, nameAr: 'ب', categoryId: '2' };
    const b = { sortOrder: 10, nameAr: 'أ', categoryId: '1' };
    expect(compareCategories(b, a)).toBeLessThan(0);
  });

  it('orders services by Arabic name then serviceId when sort equal', () => {
    const a = { sortOrder: 0, nameAr: 'قص', serviceId: 2 };
    const b = { sortOrder: 0, nameAr: 'قص', serviceId: 1 };
    expect(compareServices(b, a)).toBeLessThan(0);
  });

  it('maps known English category labels temporarily', () => {
    const names = resolveCategoryNames('Hair Cut');
    expect(names.nameEn).toBe('Hair Cut');
    expect(names.nameAr).toContain('قص');
  });

  it('places uncategorized eligible services in أخرى and omits empty cats', () => {
    const catalog = buildPublicServicesCatalog(
      [
        {
          ProID: 1,
          ProName: 'A Cut',
          ProNameAr: 'قصة أ',
          SPrice1: 100,
          DurationMinutes: 30,
          isDeleted: 0,
          ProType: 'serv',
          CatID: null,
          CatName: null,
          CatType: null,
          SortOrder: null,
        },
        {
          ProID: 2,
          ProName: 'B Cut',
          ProNameAr: 'قصة ب',
          SPrice1: 120,
          DurationMinutes: 30,
          isDeleted: 0,
          ProType: 'serv',
          CatID: 19,
          CatName: 'Hair Cut',
          CatType: 'serv',
          SortOrder: 10,
        },
        {
          ProID: 3,
          ProName: 'Product X',
          ProNameAr: null,
          SPrice1: 50,
          DurationMinutes: 10,
          isDeleted: 0,
          ProType: 'pro',
          CatID: 99,
          CatName: 'Empty Product Cat',
          CatType: 'pro',
          SortOrder: 1,
        },
      ],
      { branchCode: 'GLEEM', branchName: 'فرع جليم' },
      'test-ver',
      '2026-07-24T00:00:00.000Z',
    );

    expect(catalog.categories.some((c) => c.categoryId === UNCATEGORIZED_CATEGORY_ID)).toBe(true);
    expect(catalog.categories.find((c) => c.categoryId === UNCATEGORIZED_CATEGORY_ID)?.nameAr).toBe(
      'أخرى',
    );
    expect(catalog.categories.every((c) => c.services.length > 0)).toBe(true);
    expect(catalog.categories.some((c) => c.categoryId === '99')).toBe(false);
    expect(catalog.meta.serviceCount).toBe(2);

    const hair = catalog.services.find((s) => s.serviceId === 2)!;
    expect(hair.nameAr).toBe('قصة ب');
    expect(hair.nameEn).toBe('B Cut');
    expect(hair.categoryNameAr).toBeTruthy();
    expect(hair.categoryNameEn).toBe('Hair Cut');
    expect(catalog.groups[0]?.categoryNameAr).toBeTruthy();
    expect(catalog.groups[0]?.categoryNameEn).toBeTruthy();
  });

  it('does not duplicate service IDs across categories', () => {
    const catalog = buildPublicServicesCatalog(
      [
        {
          ProID: 10,
          ProName: 'Dup',
          ProNameAr: 'مكرر',
          SPrice1: 100,
          DurationMinutes: 20,
          isDeleted: 0,
          ProType: 'serv',
          CatID: 1,
          CatName: 'Hair Cut',
          CatType: 'serv',
          SortOrder: 10,
        },
        {
          ProID: 10,
          ProName: 'Dup',
          ProNameAr: 'مكرر',
          SPrice1: 100,
          DurationMinutes: 20,
          isDeleted: 0,
          ProType: 'serv',
          CatID: 2,
          CatName: 'Beard Cut',
          CatType: 'serv',
          SortOrder: 20,
        },
      ],
      { branchCode: 'GLEEM', branchName: 'جليم' },
      'v',
    );
    const ids = catalog.services.map((s) => s.serviceId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([10]);
  });

  it('uses persisted Arabic and English category labels while preserving category identity and service facts', () => {
    const rows = [{
      ProID: 12, ProName: 'Hair Protein', ProNameAr: 'بروتين',
      SPrice1: 700, DurationMinutes: 60, isDeleted: 0, ProType: 'serv',
      CatID: 31, CatName: 'Hair Protein', CatType: 'serv', SortOrder: 20,
      CatNameAr: 'بروتين وعناية بالشعر', CatNameEn: 'Protein & Hair Care',
    }, {
      ProID: 13, ProName: 'Retail item', ProNameAr: 'منتج',
      SPrice1: 100, DurationMinutes: 10, isDeleted: 0, ProType: 'pro',
      CatID: 99, CatName: 'Products', CatType: 'pro', SortOrder: 1,
      CatNameAr: 'منتجات', CatNameEn: 'Retail',
    }];
    const catalog=buildPublicServicesCatalog(rows,{branchCode:'GLEEM',branchName:'جليم'},'v');
    expect(catalog.categories).toHaveLength(1);
    expect(catalog.categories[0]).toMatchObject({categoryId:'31',nameAr:'بروتين وعناية بالشعر',nameEn:'Protein & Hair Care'});
    expect(catalog.services[0]).toMatchObject({serviceId:12,categoryId:'31',categoryNameAr:'بروتين وعناية بالشعر',categoryNameEn:'Protein & Hair Care',price:700,durationMinutes:60});
  });

  it.each([
    ['Beard Cut','خدمات اللحية','Beard Grooming'],
    ['Hair Styling & Finishing','تصفيف الشعر','Hair Styling & Finishing'],
    ['Hair Treatments & Care','علاج وعناية بالشعر','Hair Treatments & Care'],
    ['Hair Protein','بروتين الشعر','Hair Protein'],
    ['Waxing & Threading','إزالة الشعر بالشمع والفتلة','Waxing & Threading'],
    ['Relaxation','استرخاء ومساج','Relaxation'],
    ['Groom Add-ons','إضافات العريس','Groom Add-ons'],
    ['Groom Home Visit','زيارات العريس المنزلية','Groom Home Visit'],
    ['خدمات إضافية للشعر','خدمات إضافية للشعر','Additional Hair Services'],
  ])('has bilingual legacy fallback for %s', (name, ar, en) => {
    expect(resolveCategoryNames(name)).toEqual({nameAr:ar,nameEn:en});
  });

});
