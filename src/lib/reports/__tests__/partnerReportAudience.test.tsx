// @vitest-environment happy-dom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import { serializePartnerReport } from '../partnerReportAudience';
import PartnersEmployeesSection from '@/components/reports/partners/PartnersEmployeesSection';
import { renderPartnerEmployeeNetPdfTable } from '@/lib/services/partnersReportPdfService';

const m = vi.hoisted(() => ({ scope: vi.fn(), auth: vi.fn(), report: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({ requirePageAccess: m.auth, isAuthResult: (x: {ok?: boolean}) => x.ok === true }));
vi.mock('@/lib/services/partnersReportService', () => ({ buildPartnersMonthlyReport: m.report }));
vi.mock('@/lib/branch/partnerManagementFee', () => ({ resolvePartnersManagementFeeOrRule: async () => ({ feePercent: 10, source:'rule' }) }));
vi.mock('@/lib/branch', () => ({
  isReportBranchScope: (v: { mode?: string }) => Boolean(v.mode),
  parseReportScopeQuery: () => ({ requestedBranchId:null, requestedAllBranches:false }),
  reportScopeMetadata: () => ({}), resolvePartnersReportBranchScope: m.scope,
}));
vi.mock('@/lib/reports/partnersReportPeriod', () => ({
  validatePartnersReportMinimumPeriod: () => null, getPartnersReportCurrentMonth: () => null,
  getPartnersReportMaximum: () => null, isAfterPartnersReportMaximum: () => false,
  restrictPartnersReportPeriod: () => false, PARTNERS_REPORT_UNPUBLISHED_ERROR: 'unpublished',
}));
import { GET as controlled } from '@/app/api/admin/reports/partners/route';
import { GET as real } from '@/app/api/admin/reports/partners-real/route';

const report = {
  period: {}, partners: [{partnerCode:'a',name:'A',percentage:50}],
  summary: { operatingNet:1234, totalEmployeeAdvances:3100, operatingExpenses:211 },
  revenueDetails: [], expensesByCategory: [], employeeAdvances:[{ employeeName:'Private', totalAdvance:98765.99 }],
  employeeSummary:[{ employeeId:3,employeeName:'Synthetic <emp>',hasSpecialAccounting:true,
    ledgerSalary:86753.75, ledgerTarget:187, salaryAndTarget:86940.75, paidSalaryAndAdvances:87950.75,
    moneyTaken:98765.99, advanceExcess:55555.55, advanceDebits:98765.99, settlementCredits:200, settlementDebits:10,
    entitlement:{gross:86940.75,deductions:81940.50,net:5000.25,basis:'ledger',verifiedPeriodWithdrawals:98765.99} }],
  employeeSummaryTotals:{totalShopRevenue:4600,totalPaidSalaryAndAdvances:3100,totalSalaryAndTarget:86940.75,
    totalAdvanceExcess:55555.55,totalEntitlementDeductions:81940.50,totalNetEntitlement:5000.25},
  metadata:{generatedAt:'synthetic'},
  classifiedTotals:{payrollExpenseFromLedger:86940.75,employeePayouts:98765.99},
  classificationBreakdown:[{bucket:'employeeAdvances',amount:98765.99}],
  classifiedPartnerSplit:{cleanNetProfit:1301,legacyOperatingNet:1234,explanation:'safe'},
} as unknown as PartnersMonthlyReportResponse;
const partner = {ok:true,roles:['partner'],isSuperAdmin:false};
const admin = {ok:true,roles:['admin'],isSuperAdmin:true};
const single = {mode:'single',branchId:2};
const all = {mode:'all',branches:[{branchId:2,branchCode:'CC',branchName:'Test'}]};
beforeEach(() => {
  vi.resetAllMocks();
  m.auth.mockResolvedValue(partner); m.scope.mockResolvedValue(single); m.report.mockResolvedValue(report);
});

function expectRestricted(body: ReturnType<typeof serializePartnerReport>) {
  const json = JSON.stringify(body);
  for (const secret of ['ledgerSalary','ledgerTarget','salaryAndTarget','totalSalaryAndTarget','gross','deductions',
    'classificationBreakdown','payrollExpenseFromLedger','verifiedPeriodWithdrawals','employeeAdvances','settlementCredits',
    '86940.75','81940.5','98765.99','55555.55']) expect(json).not.toContain(secret);
  expect(body.employeeSummary[0].entitlement).toEqual({ net:5000.25 });
  expect(body.employeeSummaryTotals.totalPaidSalaryAndAdvances).toBe(3100);
  expect(body.summary.operatingNet).toBe(1234);
  expect(body.classifiedPartnerSplit?.cleanNetProfit).toBe(1301);
}
const request = () => new NextRequest('http://localhost/api/admin/reports/partners?year=2026&month=12');

it('serialized controlled response is net-only for both staff and restricted readers on every scope', async () => {
  for(const audience of [partner,admin]) {
    m.auth.mockResolvedValue(audience);
    m.scope.mockResolvedValue(single);
    const response = await controlled(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expectRestricted(await response.json());
    m.scope.mockResolvedValue(all);
    const combined = await (await controlled(request())).json();
    expectRestricted(combined.branches[0].report);
    expect(combined.consolidated.entitlements[0].total).toBe(617);
  }
});
it('real detail is retained only for authorized staff, and branch denial is unchanged', async () => {
  expectRestricted(await (await real(request())).json());
  m.scope.mockResolvedValue(all);
  expectRestricted((await (await real(request())).json()).branches[0].report);
  m.auth.mockResolvedValue(admin);
  expect((await (await real(request())).json()).branches[0].report.employeeSummary[0].ledgerSalary).toBe(86753.75);
  m.scope.mockResolvedValue(single);
  expect((await (await real(request())).json()).employeeSummary[0].ledgerSalary).toBe(86753.75);
  m.scope.mockResolvedValue(NextResponse.json({code:'DENIED'},{status:403}));
  expect((await real(request())).status).toBe(403);
});
it('screen and printable employee table show the same net only, even from detailed staff input', () => {
  const ui = renderToStaticMarkup(<PartnersEmployeesSection rows={report.employeeSummary} totals={report.employeeSummaryTotals} loading={false} />);
  const pdf = renderPartnerEmployeeNetPdfTable(report.employeeSummary, true, 5000.25);
  for(const html of [ui,pdf]) {
    expect(html).toContain('صافي المستحق');
    expect(html).toContain('5,000.25');
    expect(html).toContain('&lt;emp&gt;');
    expect(html).not.toContain('سلف');
    expect(html).not.toContain('86,940');
    expect(html).not.toContain('98,765');
  }
  expect(renderPartnerEmployeeNetPdfTable(report.employeeSummary.map(r => ({...r, entitlement:undefined})), true, null))
    .toContain('يحتاج مراجعة');
});

it('historical report uses the legacy value for screen and PDF without changing P&L or guessing net', () => {
 const legacy={...report, period:{...report.period,year:2026,month:11},
   employeeSummary:report.employeeSummary.map(row=>({...row,historicalSalaryAndTarget:7000.25,entitlement:{basis:'controlled',net:null} as const})),
   employeeSummaryTotals:{...report.employeeSummaryTotals,totalNetEntitlement:null,historicalTotalSalaryAndTarget:7000.25}};
 const safe=serializePartnerReport(legacy,'controlled',partner);
 expect(safe.employeeSummary[0].entitlement).toEqual({net:null});
 expect(safe.employeeSummary[0].historicalSalaryAndTarget).toBe(7000.25);
 expect(safe.employeeSummaryTotals.historicalTotalSalaryAndTarget).toBe(7000.25);
 expect(safe.summary).toEqual(report.summary);
 expect(safe.classifiedPartnerSplit).toEqual(report.classifiedPartnerSplit);
 expect(JSON.stringify(safe)).not.toContain('ledgerSalary');
 for(const html of [renderToStaticMarkup(<PartnersEmployeesSection rows={legacy.employeeSummary} totals={legacy.employeeSummaryTotals} loading={false}/>) ,
   renderPartnerEmployeeNetPdfTable(legacy.employeeSummary,true,null,legacy.employeeSummaryTotals.historicalTotalSalaryAndTarget)]) {
   expect(html).toContain('راتب + تارجت');
   expect(html).toContain('7,000.25');
   expect(html).not.toContain('يحتاج مراجعة');
   expect(html).not.toContain('86,940');
 }
});