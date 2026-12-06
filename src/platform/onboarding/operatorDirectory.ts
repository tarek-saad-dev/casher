import type { TenantSummary } from '@/platform/onboarding/types';

export type TenantFilter = 'all' | 'trial' | 'active' | 'past_due' | 'suspended' | 'cancelled' | 'none' | 'other';
export const DIRECTORY_PAGE_SIZE = 25;
const known = new Set(['trial','active','past_due','suspended','cancelled']);
export function tenantFilterKey(row: TenantSummary): Exclude<TenantFilter,'all'> {
  const status=row.subscriptionStatus;
  return status===null?'none':known.has(status)?status as Exclude<TenantFilter,'all'>:'other';
}
export function directoryStats(rows: readonly TenantSummary[]) {
  const counts:Record<TenantFilter,number>={all:rows.length,trial:0,active:0,past_due:0,suspended:0,cancelled:0,none:0,other:0};
  for(const row of rows)counts[tenantFilterKey(row)]++;
  return counts;
}
export function filterTenantDirectory(rows: readonly TenantSummary[], query:string, filter:TenantFilter, industry:string) {
  const q=query.trim().normalize('NFC').toLocaleLowerCase('ar-EG');
  return rows.filter(row=>(filter==='all'||tenantFilterKey(row)===filter)
    &&(industry==='all'||(row.industryPackCode??'none')===industry)
    &&(!q||[row.name,row.code].some(s=>s.normalize('NFC').toLocaleLowerCase('ar-EG').includes(q))))
    .sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)||a.code.localeCompare(b.code));
}
export function directoryPage<T>(rows:readonly T[], page:number) {
  const totalPages=Math.max(1,Math.ceil(rows.length/DIRECTORY_PAGE_SIZE));
  const current=Math.max(1,Math.min(totalPages,Math.trunc(page)||1));
  return {current,totalPages,items:rows.slice((current-1)*DIRECTORY_PAGE_SIZE,current*DIRECTORY_PAGE_SIZE)};
}
