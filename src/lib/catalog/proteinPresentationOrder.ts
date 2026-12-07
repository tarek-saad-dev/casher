import type { ServiceCatalogResponse, ServiceCatalogItem } from './serviceCatalog.types';

/** Presentation only: preserve category membership, price, identity and unknown rows. */
function normalizeLabel(label: string): string {
  return label.normalize('NFKC').toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/gu, '')
    .replace(/[أإآ]/gu, 'ا')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function proteinRank(item: ServiceCatalogItem): number | null {
  const words = new Set(
    [item.nameEn, item.nameAr ?? ''].flatMap(label => normalizeLabel(label).split(' ')),
  );
  const any = (...terms: string[]) => terms.some(term => words.has(term));
  if (!any('protein', 'بروتين', 'البروتين')) return null;

  const families = [
    any('argan', 'ارجان', 'ارغان', 'الارجان', 'الارغان'),
    any('caviar', 'كافيار', 'الكافيار', 'كڤيار'),
    any('organic', 'عضوي', 'العضوي', 'عضوى', 'اورجانيك', 'اورغانيك'),
  ];
  const lengths = [
    any('short', 'قصير', 'القصير', 'قصيرة'),
    any('medium', 'mid', 'middle', 'متوسط', 'المتوسط', 'متوسطة', 'وسط', 'الوسط'),
    any('long', 'طويل', 'الطويل', 'طويلة'),
  ];
  if (families.filter(Boolean).length !== 1 || lengths.filter(Boolean).length !== 1) return null;
  return families.indexOf(true) * 3 + lengths.indexOf(true);
}

/**
 * Opt-in website ordering. Only positively classified protein variants are
 * reordered within their existing slots; unknowns and non-protein rows stay put.
 * No database writes or change to default popularity sorting.
 */
export function orderProteinPresentation(catalog: ServiceCatalogResponse): ServiceCatalogResponse {
  return {
    ...catalog,
    categories: catalog.categories.map(category => {
      const ranked = category.services.flatMap((item, index) => {
        const rank = proteinRank(item);
        return rank === null ? [] : [{ item, index, rank }];
      });
      if (ranked.length < 2) return category;
      const sorted = [...ranked].sort((a, b) => a.rank - b.rank || a.index - b.index);
      const services = [...category.services];
      ranked.forEach((entry, index) => { services[entry.index] = sorted[index]!.item; });
      return { ...category, services };
    }),
  };
}
