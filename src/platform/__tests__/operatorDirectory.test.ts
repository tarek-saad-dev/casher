import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { TenantSummary } from '@/platform/onboarding/types';
import { directoryStats, filterTenantDirectory, directoryPage } from '@/platform/onboarding/operatorDirectory';

const tenant=(code:string, overrides:Partial<TenantSummary>={}):TenantSummary=>({
  tenantId:code,code,name:code,status:'active',defaultTimezone:'Africa/Cairo',
  locationCount:1,userCount:1,planCode:'starter',subscriptionStatus:'trial',
  industryPackCode:'salon',createdAt:'2026-12-01T00:00:00Z',...overrides,
});
const rows=[tenant('CASHER_BOOT',{name:'CUT',subscriptionStatus:'active'}),
  tenant('DRVO_A',{name:'صالون النور',createdAt:'2026-12-05T00:00:00Z'}),
  tenant('DRVO_B',{subscriptionStatus:'past_due',industryPackCode:'supermarket'}),
  tenant('DRVO_C',{subscriptionStatus:null,industryPackCode:null}),
  tenant('DRVO_D',{subscriptionStatus:'future_unknown'}),
];
describe('operator directory',()=>{
  it('counts recorded subscription statuses without treating them as access or payment',()=>{
    expect(directoryStats(rows)).toEqual({all:5,trial:1,active:1,past_due:1,suspended:0,cancelled:0,none:1,other:1});
  });
  it('searches by Arabic name or case-insensitive code and preserves the protected tenant',()=>{
    expect(filterTenantDirectory(rows,'  صالون النور ','all','all').map(x=>x.code)).toEqual(['DRVO_A']);
    expect(filterTenantDirectory(rows,'casher_boot','all','all').map(x=>x.code)).toEqual(['CASHER_BOOT']);
  });
  it('combines status and industry filters and handles missing values',()=>{
    expect(filterTenantDirectory(rows,'','past_due','supermarket').map(x=>x.code)).toEqual(['DRVO_B']);
    expect(filterTenantDirectory(rows,'','none','none').map(x=>x.code)).toEqual(['DRVO_C']);
    expect(filterTenantDirectory(rows,'','other','all').map(x=>x.code)).toEqual(['DRVO_D']);
    expect(filterTenantDirectory(rows,'','active','supermarket')).toEqual([]);
  });
  it('sorts latest first without mutating the fetched list',()=>{
    const snapshot=rows.map(x=>x.code);
    expect(filterTenantDirectory(rows,'','all','all')[0].code).toBe('DRVO_A');
    expect(rows.map(x=>x.code)).toEqual(snapshot);
  });
  it('renders at most 25 rows per page and clamps invalid or stale pages',()=>{
    const data=Array.from({length:62},(_,i)=>tenant('T'+i));
    expect(directoryPage(data,1).items).toHaveLength(25);
    expect(directoryPage(data,2).items).toHaveLength(25);
    expect(directoryPage(data,99)).toMatchObject({current:3,totalPages:3,items:data.slice(50)});
    expect(directoryPage(data,-1).current).toBe(1);
    expect(directoryPage([],4)).toEqual({current:1,totalPages:1,items:[]});
  });
  it('keeps the platform server authorization and avoids automatic mutations',()=>{
    const page=readFileSync('src/app/platform/page.tsx','utf8');
    const layout=readFileSync('src/app/platform/layout.tsx','utf8');
    const route=readFileSync('src/app/api/admin/platform/tenants/route.ts','utf8');
    expect(layout).toContain('await requirePlatformOperator()');
    expect(route).toContain('await requirePlatformOperator()');
    expect(page).toContain("'/api/admin/platform/tenants'");
    expect(page).toContain('controller.abort()');
    expect(page).toContain('htmlFor="operator-tenant-industry"');
    expect(page).toContain('id="operator-tenant-industry"');
    expect(page).not.toMatch(/method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/);
  });
  it('uses canonical subscription transitions, protects bootstrap and does not display legacy prices',()=>{
    const detail=readFileSync('src/app/platform/tenants/[tenantId]/page.tsx','utf8');
    expect(detail).toContain('nextSubscriptionStatus(recordedStatus, a.action)');
    expect(detail).toContain('isBoot || !recordedStatus');
    expect(detail).toContain('window.confirm');
    expect(detail).toContain('expectedRevision: detail?.subscription?.revision');
    expect(detail).not.toContain('getPlanPricing(');
    expect(detail).toContain('if (mutation.current || stale) return');
    expect(detail).toContain('key={tenantId}');
    expect(detail).toContain('d.tenant.tenantId.toLowerCase() !== tenantId.toLowerCase()');
    expect(detail).toContain('r.tenantId.toLowerCase() !== tenantId.toLowerCase()');
    expect(detail).toContain('disabled={busy || stale || isBoot');
    expect(detail).toContain('setStale(true)');
  });
});
