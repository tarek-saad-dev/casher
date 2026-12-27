import { resolveCategoryNames } from '@/lib/booking/publicBookingServicePolicy';

type CategoryNameRow = { CatName?:unknown; CatNameAr?:unknown; CatNameEn?:unknown };
const text=(value:unknown)=>typeof value==='string'?value.trim():'';

export function categoryDisplayWire(row:CategoryNameRow) {
  const labels=resolveCategoryNames(text(row.CatName),text(row.CatNameAr),text(row.CatNameEn));
  return {CatNameAr:labels.nameAr,CatNameEn:labels.nameEn,hasExplicitDisplayNames:!!text(row.CatNameAr)&&!!text(row.CatNameEn)};
}

/** undefined = legacy caller; null = malformed explicit pair. */
export function parseCategoryDisplayWrite(body:Record<string,unknown>): {ar:string;en:string}|null|undefined {
  if(!Object.prototype.hasOwnProperty.call(body,'CatNameAr')&&!Object.prototype.hasOwnProperty.call(body,'CatNameEn'))return undefined;
  const ar=text(body.CatNameAr),en=text(body.CatNameEn);
  if(!ar||!en||ar.length>200||en.length>200||/[\u0000-\u001f\u007f]/.test(ar+en))return null;
  return {ar,en};
}
