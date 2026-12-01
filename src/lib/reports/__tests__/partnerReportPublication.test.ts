import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getPartnersReportMaximum, getPartnersReportAllowedYears, getPartnersReportAllowedMonths,
  clampPartnersReportMonth, restrictPartnersReportPeriod, isAfterPartnersReportMaximum,
} from '../partnersReportPeriod';

const mocks=vi.hoisted(()=>({auth:vi.fn(),scope:vi.fn(),build:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requirePageAccess:mocks.auth,isAuthResult:(x:any)=>x?.ok===true}));
vi.mock('@/lib/branch',()=>({
  parseReportScopeQuery:()=>({}), resolvePartnersReportBranchScope:mocks.scope,
  isReportBranchScope:()=>true, reportScopeMetadata:()=>({mode:'single'}),
}));
vi.mock('@/lib/services/partnersReportService',()=>({buildPartnersMonthlyReport:mocks.build}));

describe('partner report calendar publication',()=>{
  it('opens the ongoing month at midnight Cairo, not operational grace',()=>{
    expect(getPartnersReportMaximum(new Date('2026-11-30T21:59:59Z'))).toEqual({year:2026,month:11});
    expect(getPartnersReportMaximum(new Date('2026-11-30T22:00:00Z'))).toEqual({year:2026,month:12});
  });
  it('handles January rollover, minimum and capped selectors',()=>{
    const maximum=getPartnersReportMaximum(new Date('2026-12-31T22:00:00Z'));
    expect(maximum).toEqual({year:2027,month:1});
    expect(getPartnersReportAllowedYears(new Date('2027-01-01T00:00:00Z'),maximum)).toEqual([2026,2027]);
    expect(getPartnersReportAllowedMonths(2026,{year:2026,month:10})).toEqual([6,7,8,9,10]);
    expect(getPartnersReportAllowedMonths(2027,maximum)).toEqual([1]);
    expect(clampPartnersReportMonth(2027,2,maximum)).toEqual(maximum);
    expect(clampPartnersReportMonth(2026,1,maximum)).toEqual({year:2026,month:6});
    expect(isAfterPartnersReportMaximum(2026,12,maximum)).toBe(false);
  });
  it('preserves existing staff permissions',()=>{
    expect(restrictPartnersReportPeriod({roles:['partner']})).toBe(true);
    for(const role of ['admin','manager','super_admin']) {
      expect(restrictPartnersReportPeriod({roles:['partner',role]})).toBe(false);
    }
    expect(restrictPartnersReportPeriod({roles:['partner'],isSuperAdmin:true})).toBe(false);
    expect(restrictPartnersReportPeriod({roles:['partner'],userLevel:'admin'})).toBe(false);
    expect(restrictPartnersReportPeriod({roles:['cashier']})).toBe(false);
    expect(clampPartnersReportMonth(2026,11)).toEqual({year:2026,month:11});
  });
});

describe('partner report server publication guard',()=>{
  beforeEach(()=>{
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T21:59:59Z'));
    mocks.auth.mockResolvedValue({ok:true,roles:['partner'],userLevel:'user',isSuperAdmin:false});
    mocks.scope.mockResolvedValue({mode:'single',branchId:1});
    mocks.build.mockResolvedValue({summary:{}});
  });
  afterEach(()=>{vi.useRealTimers();vi.clearAllMocks();});
  async function request(variant:'partners'|'partners-real',query:string){
    const route=variant==='partners'
      ? await import('@/app/api/admin/reports/partners/route')
      : await import('@/app/api/admin/reports/partners-real/route');
    return route.GET(new Request('http://localhost/api?'+query) as import('next/server').NextRequest);
  }
  for(const variant of ['partners','partners-real'] as const){
    it(variant+' rejects future months before report reads',async()=>{
      for(const query of ['year=2026&month=12','year=2026&month=12&scope=all','year=2027&month=1']){
        const response=await request(variant,query);
        expect(response.status).toBe(403);
        expect((await response.json()).code).toBe('PARTNER_REPORT_UNPUBLISHED');
      }
      expect(mocks.scope).not.toHaveBeenCalled();
      expect(mocks.build).not.toHaveBeenCalled();
    });
    it(variant+' defaults to last completed month and permits the ongoing month',async()=>{
      expect((await request(variant,'')).status).toBe(200);
      expect(mocks.build.mock.calls[0].slice(0,3)).toEqual([2026,10,1]);
      expect((await request(variant,'year=2026&month=11')).status).toBe(200);
      expect(mocks.build.mock.calls[1].slice(0,3)).toEqual([2026,11,1]);
      vi.setSystemTime(new Date('2026-11-30T22:00:00Z'));
      expect((await request(variant,'year=2026&month=12')).status).toBe(200);
      expect(mocks.build.mock.calls[2].slice(0,3)).toEqual([2026,12,1]);
      expect((await request(variant,'')).status).toBe(200);
      expect(mocks.build.mock.calls[3].slice(0,3)).toEqual([2026,11,1]);
    });
    it(variant+' leaves staff current-month access and minimum guard unchanged',async()=>{
      mocks.auth.mockResolvedValue({ok:true,roles:['admin','partner'],userLevel:'admin',isSuperAdmin:false});
      expect((await request(variant,'year=2026&month=11')).status).toBe(200);
      expect((await request(variant,'year=2026&month=5')).status).toBe(400);
      expect(mocks.build).toHaveBeenCalledTimes(1);
    });
  }
});
