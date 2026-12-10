import { describe, expect, it } from 'vitest';
import { isMysteryBoxType, ordinaryCatalogOptions } from '../catalog-item-policy';

describe('catalog item UI policy', () => {
  it.each(['MYSTERY_BOX','mystery_box',' MYSTERY_BOX '])('reserves box type %s', value => expect(isMysteryBoxType(value)).toBe(true));
  it('keeps ordinary items and excludes box type from mutation options without mutating labels', () => {
    const labels = { CUSTOM: 'Custom', MYSTERY_BOX: 'Box', DISCOUNT_AMOUNT: 'Discount' };
    expect(ordinaryCatalogOptions(labels)).toEqual([['CUSTOM','Custom'],['DISCOUNT_AMOUNT','Discount']]);
    expect(labels.MYSTERY_BOX).toBe('Box');
    expect(isMysteryBoxType('CUSTOM')).toBe(false);
    expect(isMysteryBoxType(undefined)).toBe(false);
  });
});
