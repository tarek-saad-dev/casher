// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import MonthlyBusinessReportPage from '@/app/reports/monthly/page';

vi.mock('@/components/session/OperationalToast',()=>({useOperationalToast:()=>({showErrorToast:vi.fn()})}));
vi.mock('@/lib/services/MonthlyReportPDFService',()=>({generateMonthlyReportPDF:vi.fn(),downloadPDF:vi.fn()}));
vi.mock('@/components/reports/FinancialClassificationPanel',()=>({default:()=>null}));
vi.mock('@/components/reports/MonthlyFinancialEquations',()=>({default:({result}:any)=><div data-testid="distribution-base">{result.baseAmount}</div>}));
const legacy={totalRevenue:0,totalExpenses:-100,netProfit:100,totalInvoices:1,partners:[{name:'A',percentage:100}]};
const cash={incoming:100,outgoing:0,net:100};
let response:any;
beforeEach(()=>{
  response={...legacy,reportMetrics:{legacyBasis:'cash-derived',cashMovement:cash,classifiedProfit:null}};
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>response})));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals()});
describe('monthly screen cash vs profit',()=>{
  it('labels cash and refuses to distribute the employee liability deposit',async()=>{
    render(<MonthlyBusinessReportPage/>);
    await waitFor(()=>expect(screen.getByText('صافي حركة الخزنة (ليس ربحًا)')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('لا يجوز توزيع رصيد الخزنة كأرباح');
    expect(screen.queryByTestId('distribution-base')).toBeNull();
  });
  it('shows classified zero as estimate but directs to dedicated report, never computes partner payout',async()=>{
    response.reportMetrics.classifiedProfit={revenue:0,expenses:0,net:0};
    render(<MonthlyBusinessReportPage/>);
    await waitFor(()=>expect(screen.getByText('صافي الربح التشغيلي التقديري')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('تقرير الشركاء المخصص');
    expect(screen.queryByTestId('distribution-base')).toBeNull();
  });
  it('old API without explicit metrics is unavailable rather than silently falling back',async()=>{
    response=legacy;
    render(<MonthlyBusinessReportPage/>);
    await waitFor(()=>expect(screen.getAllByText('غير متاح')).toHaveLength(3));
    expect(screen.queryByTestId('distribution-base')).toBeNull();
  });
});
