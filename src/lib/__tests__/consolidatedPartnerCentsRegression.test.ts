import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
const setup = vi.hoisted(() => ({
  reports: new Map<number, { summary: {operatingNet:number}, partners: {partnerCode:string,name:string,percentage:number}[] }>(),
}));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: vi.fn(async () => ({ ok: true, userId:1, isSuperAdmin:true, roles:['super_admin'], tenantId:'11111111-1111-4111-8111-111111111111' })),
  isAuthResult: (v:any) => v.ok === true,
}));
vi.mock('@/lib/services/partnersReportService', () => ({
  buildPartnersMonthlyReport: vi.fn(async (...args: unknown[]) => setup.reports.get(Number(args[2]))),
}));
vi.mock('@/lib/branch/partnerManagementFee', () => ({
  resolvePartnersManagementFeeOrRule: vi.fn(async () => ({feePercent:5,source:'synthetic'})),
}));
vi.mock('@/lib/reports/partnerReportAudience', () => ({ serializePartnerReport: (report:unknown) => report }));
vi.mock('@/lib/branch', () => ({
  isReportBranchScope: (v:any) => v?.mode === 'all',
  parseReportScopeQuery: () => ({ requestedAllBranches:true, requestedBranchId:null }),
  reportScopeMetadata: (v:any) => v,
  resolvePartnersReportBranchScope: vi.fn(async () => ({ mode:'all', branchIds:[1,2], branches:[{
    branchId:1, branchCode:'A', branchName:'Alpha',shortName:null,
  }, {
    branchId:2, branchCode:'B', branchName:'Beta',shortName:null,
  }]})),
}));
import { GET as controlled } from '@/app/api/admin/reports/partners/route';
import { GET as live } from '@/app/api/admin/reports/partners-real/route';

function setReport(branch:number,net:number, shares:Record<string,number>) {
  setup.reports.set(branch,{
    summary:{operatingNet: net},
    partners:Object.entries(shares).map(([partnerCode,percentage]) => ({partnerCode,name:partnerCode,percentage})),
  });
}

describe.each([['controlled', controlled],['real', live]] as const)('consolidated %s API exact cents', (_label,GET)=>{
  beforeEach(()=>setup.reports.clear());
  async function request(month=12){
    const res=await GET(new NextRequest('http://localhost/api/admin/reports/partners?year=2026&month='+month+'&scope=all'));
    expect(res.status).toBe(200);
    const result=await res.json();
    return result.consolidated;
  }
  it('preserves pre-December entitlement numbers exactly',async()=>{
    setReport(1,0.01,{B:50,A:50});setReport(2,0,{A:50,B:50});
    const x=await request(11);
    expect(x.entitlements).toEqual(expect.arrayContaining([{partnerCode:'A',name:'A',total:0.01},{partnerCode:'B',name:'B',total:0.01}]));
    expect(x.roundingReviewRequired).toBeUndefined();
  });
  it('distributes a single cent only once, deterministic partner-code tie order',async()=>{
    setReport(1,0.01,{B:50,A:50});
    setReport(2,0,{A:50,B:50});
    const x=await request();
    expect(x.operatingNet).toBe(0.01);
    expect(x.entitlements).toEqual(expect.arrayContaining([{partnerCode:'A',name:'A',total:0.01},{partnerCode:'B',name:'B',total:0}]));
    expect(x.entitlements.reduce((s:number,p:{total:number})=>s+Math.round(p.total*100),0)).toBe(1);
  });
  it('allocates each branch loss/profit by its own agreed percentages then consolidates',async()=>{
    setReport(1,-0.01,{A:50,B:50});
    setReport(2,1.01,{A:25,B:75});
    const x=await request();
    expect(x.operatingNet).toBe(1);
    expect(x.entitlements).toEqual(expect.arrayContaining([{partnerCode:'A',name:'A',total:0.24},{partnerCode:'B',name:'B',total:0.76}]));
    expect(x.entitlements.reduce((s:number,p:{total:number})=>s+Math.round(p.total*100),0)).toBe(100);
  });
  it('flags invalid percentage sets instead of inventing a balanced payout',async()=>{
    setReport(1,1,{A:80}); setReport(2,0,{A:50,B:50});
    const x=await request();
    expect(x.operatingNet).toBe(1);
    expect(x.entitlements).toEqual(expect.arrayContaining([{partnerCode:'A',name:'A',total:0.8},{partnerCode:'B',name:'B',total:0}]));
    expect(x.roundingReviewRequired).toBe(true);
    expect(x.reviewBranchIds).toEqual([1]);
    expect(x.roundingDifference).toBe(0.2);
  });
});
