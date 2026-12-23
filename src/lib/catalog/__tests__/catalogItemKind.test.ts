import { describe, expect, it } from 'vitest';
import { canonicalCatalogKind, resolveCatalogWriteKind, resolveCatalogSnapshotKind } from '../catalogItemKind';
describe('explicit catalogue item kinds',()=>{
  it('normalizes only typed values rather than names, barbers, prices or durations',()=>{
    expect(canonicalCatalogKind(' SERVICE ')).toBe('serv');
    expect(canonicalCatalogKind('products')).toBe('pro');
    expect(canonicalCatalogKind('Full Highlights')).toBeNull();
  });
  it('requires new or untyped item to have positive type evidence',()=>{
    expect(resolveCatalogWriteKind({requested:'serv'})).toEqual({kind:'serv'});
    expect(resolveCatalogWriteKind({selectedCategory:'pro'})).toEqual({kind:'pro'});
    expect(resolveCatalogWriteKind({})).toEqual({error:'kind-required'});
    expect(resolveCatalogWriteKind({requested:'Full Highlights'})).toEqual({error:'invalid-kind'});
  });
  it('preserves historical product or service classification and rejects conflicts',()=>{
    expect(resolveCatalogWriteKind({existingItem:'pro',requested:'serv'})).toEqual({error:'kind-conflict'});
    expect(resolveCatalogWriteKind({existingItem:'product',selectedCategory:'serv'})).toEqual({error:'kind-conflict'});
    expect(resolveCatalogWriteKind({existingCategory:'pro',requested:'serv'})).toEqual({error:'kind-conflict'});
    expect(resolveCatalogWriteKind({requested:'pro',selectedCategory:'serv'})).toEqual({error:'kind-conflict'});
    expect(resolveCatalogWriteKind({existingItem:'services'})).toEqual({kind:'serv'});
  });
  it('snapshots only unambiguous typed catalogue evidence',()=>{
    expect(resolveCatalogSnapshotKind('serv','service')).toBe('serv');
    expect(resolveCatalogSnapshotKind(null,'pro')).toBe('pro');
    expect(resolveCatalogSnapshotKind('pro','serv')).toBeNull();
    expect(resolveCatalogSnapshotKind(null,null)).toBeNull();
  });
});
