export type LookbookState = 'draft' | 'published' | 'archived';
export type LookbookCopy = {
  titleAr: string; titleEn: string; descriptionAr: string; descriptionEn: string;
  styleTag: string; lengthTag: string; sortOrder: number; state: LookbookState;
};
export type LookbookEntry = LookbookCopy & { id: string; revision: number; imageUrl: string };
export const LOOKBOOK_MAX_ENTRIES = 200;
export const LOOKBOOK_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const allowed = new Set(['titleAr','titleEn','descriptionAr','descriptionEn','styleTag','lengthTag','sortOrder','state']);
export class LookbookInputError extends Error {}
export function validateCopy(raw: unknown): LookbookCopy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new LookbookInputError('Invalid content');
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key => !allowed.has(key))) throw new LookbookInputError('Unexpected field');
  const str = (key: string, max: number, required = false) => {
    const val = input[key];
    if (typeof val !== 'string' || val.length > max || (required && !val.trim())) throw new LookbookInputError('Invalid ' + key);
    return val.trim();
  };
  const sortOrder = input.sortOrder;
  if (typeof sortOrder !== 'number' || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) throw new LookbookInputError('Invalid sort order');
  const state = input.state;
  if (state !== 'draft' && state !== 'published' && state !== 'archived') throw new LookbookInputError('Invalid state');
  return { titleAr: str('titleAr',128,true), titleEn: str('titleEn',128,true), descriptionAr: str('descriptionAr',600), descriptionEn: str('descriptionEn',600), styleTag: str('styleTag',64), lengthTag: str('lengthTag',32), sortOrder, state };
}
export function validEntryId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
}
export function publicLookbook(entries: readonly LookbookEntry[]): Omit<LookbookEntry,'revision'|'state'>[] {
  return entries.filter(row => row.state === 'published').sort((a,b) => a.sortOrder-b.sortOrder || a.id.localeCompare(b.id)).map(row => ({id:row.id,titleAr:row.titleAr,titleEn:row.titleEn,descriptionAr:row.descriptionAr,descriptionEn:row.descriptionEn,styleTag:row.styleTag,lengthTag:row.lengthTag,sortOrder:row.sortOrder,imageUrl:row.imageUrl}));
}
