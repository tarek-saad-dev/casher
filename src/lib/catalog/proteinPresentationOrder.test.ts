import { describe, expect, it } from 'vitest';
import { orderProteinPresentation } from './proteinPresentationOrder';
import type { ServiceCatalogItem, ServiceCatalogResponse } from './serviceCatalog.types';

function item(id: number, nameEn: string, nameAr: string | null = null): ServiceCatalogItem {
  return { id, nameEn, nameAr, price: id * 100, bonus: 0, durationMinutes: 60,
    imageUrl: null, isActive: true, salesCount: id, categoryId: 1, hasSteps: false, stepsCount: 0 };
}
function catalog(services: ServiceCatalogItem[]): ServiceCatalogResponse {
  return { ok: true, meta: { categoryCount: 1, serviceCount: services.length,
    filters: { activeOnly: true, type: 'serv', categoryId: null, search: null, includeEmpty: false },
    generatedAt: '2026-12-07T00:00:00.000Z' },
    categories: [{ id: 1, name: 'Hair treatment', type: 'serv', sortOrder: 1,
      serviceCount: services.length, services }] };
}

describe('opt-in protein presentation', () => {
  it('orders family then short/medium/long, across Arabic and English without changing rows', () => {
    const rows = [
      item(9, 'Organic Protein Long'), item(8, 'Organic Protein Medium'),
      item(7, 'Organic Protein Short'), item(6, 'Onyx Caviar Protein Long'),
      item(5, 'Onyx Caviar Protein Medium'), item(4, 'Onyx Caviar Protein Short'),
      item(3, '', 'بروتين أرجان طويل'), item(2, '', 'بروتين أرجان وسط'),
      item(1, '', 'بروتين أرجان قصير'),
    ];
    const original = catalog(rows);
    const result = orderProteinPresentation(original);
    expect(result.categories[0].services.map(s => s.id)).toEqual([1,2,3,4,5,6,7,8,9]);
    expect(original.categories[0].services.map(s => s.id)).toEqual([9,8,7,6,5,4,3,2,1]);
    expect(result.categories[0].services[0]).toBe(rows[8]);
    expect(result.meta).toBe(original.meta);
  });
  it('keeps unrelated, unknown and conflicting labels at their original positions', () => {
    const original = catalog([
      item(5, 'Organic Protein Long'), item(2, 'Hair Botox'),
      item(3, 'Short Hair Protein'), item(4, 'Argan Protein Short', 'بروتين كافيار قصير'),
      item(1, 'Argan Protein Short'), item(6, 'Argan Oil Short'),
    ]);
    expect(orderProteinPresentation(original).categories[0].services.map(s => s.id))
      .toEqual([1,2,3,4,5,6]);
  });
  it('does not move services across categories or reorder equal variants', () => {
    const original = catalog([item(2, 'Argan Protein Short'), item(1, 'Argan Protein Short')]);
    const extra = { ...original.categories[0], id: 2, services: [item(3, 'Organic Protein Short')], serviceCount: 1 };
    original.categories.push(extra);
    const result = orderProteinPresentation(original);
    expect(result.categories[0].services.map(s => s.id)).toEqual([2,1]);
    expect(result.categories[1]).toBe(extra);
  });
  it('handles empty categories', () => {
    const original = catalog([]);
    expect(orderProteinPresentation(original)).toEqual(original);
  });
});
