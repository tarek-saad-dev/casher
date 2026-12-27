import { describe, expect, it } from 'vitest';
import { publicLookbook, validateCopy, validEntryId } from './contract';
const copy = {titleAr:'???',titleEn:'Style',descriptionAr:'',descriptionEn:'',styleTag:'fade',lengthTag:'short',sortOrder:0,state:'draft'} as const;
describe('lookbook contract',()=>{
  it('starts empty',()=>expect(publicLookbook([])).toEqual([]));
  it('validates bilingual text and rejects system fields',()=>{
    expect(validateCopy(copy)).toEqual(copy);
    expect(()=>validateCopy({...copy,tenantId:'other'})).toThrow();
    expect(()=>validateCopy({...copy,titleEn:' '})).toThrow();
    expect(()=>validateCopy({...copy,sortOrder:-1})).toThrow();
  });
  it('omits unpublished entries and private revision from projection',()=>{
    const draft={...copy,id:'a',revision:1,imageUrl:'https://example.invalid/a'};
    const published={...draft,id:'b',state:'published' as const};
    const archived={...draft,id:'c',state:'archived' as const};
    expect(publicLookbook([draft,{...published,internalTenantId: 'private'} as typeof published,archived])).toEqual([{id:'b',titleAr:copy.titleAr,titleEn:copy.titleEn,descriptionAr:'',descriptionEn:'',styleTag:'fade',lengthTag:'short',sortOrder:0,imageUrl:published.imageUrl}]);
    expect(validEntryId('not-an-id')).toBe(false);
  });
});
