import { describe,it,expect,vi,beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only',()=>({}));
const state=vi.hoisted(()=>({ classified:false, totals:null as any, revenue:0, incoming:100, outgoing:0 }));
vi.mock('@/lib/api-auth',()=>({
  requirePageAccess:vi.fn(async()=>({ok:true,userId:1,tenantId:'11111111-1111-4111-8111-111111111111'})),
  isAuthResult:(v:any)=>v.ok===true,
}));
vi.mock('@/lib/branch',()=>({
  isReportBranchScope:(v:any)=>v?.mode==='single',
  parseReportScopeQuery:()=>({requestedBranchId:null,requestedAllBranches:false}),
  reportScopeMetadata:()=>({mode:'single'}),
  resolveReportBranchScope:vi.fn(async()=>({mode:'single',branchId:1})),
  getEffectiveBranchPartnerShares:vi.fn(async()=>[]),
  toPartnerPercentageList:vi.fn(()=>[{name:'A',percentage:100,partnerCode:'A'}]),
  PartnerShareConfigError:class extends Error{},
}));
vi.mock('@/lib/reports/employeeServicesRevenue',()=>({
  getAllEmployeesRevenueTotal:vi.fn(async()=>state.revenue),
}));
vi.mock('@/lib/services/TreasurySummaryService',()=>({
  getMonthlyFinancialSummary:vi.fn(async()=>({
    totalIncoming:state.incoming,totalOutgoing:state.outgoing,netAmount:state.incoming-state.outgoing,transactionsCount:1,
  })),
}));
vi.mock('@/lib/accounting/financialReportFlags',()=>({isFinancialReportClassificationEnabled:()=>state.classified}));
vi.mock('@/lib/accounting/financialReportClassificationService',()=>({
  maybeBuildClassificationPayload:vi.fn(async()=>({classificationEnabled:true,classifiedTotals:state.totals})),
}));
import { GET } from '@/app/api/reports/monthly/route';

async function request(){
 const r=await GET(new NextRequest('http://localhost/api/reports/monthly?year=2026&month=12'));
 expect(r.status).toBe(200);return r.json();
}
describe('monthly report treasury cash must never impersonate operating profit',()=>{
 beforeEach(()=>{state.classified=false;state.totals=null;state.revenue=0;state.incoming=100;state.outgoing=0;});
 it('preserves compatibility fields but reports employee-funding-only cash as +100 with NO verified profit',async()=>{
  const x=await request();
  expect({totalRevenue:x.totalRevenue,totalExpenses:x.totalExpenses,netProfit:x.netProfit}).toEqual({totalRevenue:0,totalExpenses:-100,netProfit:100});
  expect(x.reportMetrics).toEqual({legacyBasis:'cash-derived',cashMovement:{incoming:100,outgoing:0,net:100},classifiedProfit:null});
 });
 it('classified funding-only month has cash +100 but zero P&L and 0 distributable profit',async()=>{
  state.classified=true;state.totals={salesRevenue:0,otherBusinessIncome:0,nonRevenueCashIn:100,operatingExpense:0,payrollExpenseFromLedger:0,cleanNetProfit:0,uncategorizedCashIn:0,uncategorizedCashOut:0};
  const x=await request();
  expect(x.netProfit).toBe(100); // legacy external clients only
  expect(x.reportMetrics).toEqual({legacyBasis:'cash-derived',cashMovement:{incoming:100,outgoing:0,net:100},classifiedProfit:{revenue:0,expenses:0,net:0}});
 });
 it('returns no distributable P&L when unclassified movements remain',async()=>{
  state.classified=true;state.totals={salesRevenue:0,otherBusinessIncome:0,nonRevenueCashIn:0,operatingExpense:0,payrollExpenseFromLedger:0,cleanNetProfit:0,uncategorizedCashIn:100,uncategorizedCashOut:0};
  const x=await request();expect(x.reportMetrics?.classifiedProfit).toBeNull();
 });
});
