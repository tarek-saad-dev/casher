// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ExpensesPage from './page';

const session = vi.hoisted(() => ({ manager: true }));
vi.mock('@/hooks/useSession', () => ({
  useSession: () => ({
    shift: { ID: 1 }, activeBranch: { branchId: 1 }, access: {
      userLevel: session.manager ? 'admin' : 'cashier',
      isSuperAdmin: false, roles: session.manager ? ['manager'] : ['cashier'],
      allowedPagePaths: session.manager ? ['/admin/hr', '/expenses'] : ['/expenses'],
    },
  }),
}));
vi.mock('@/components/session/ShiftOperationalGateProvider', () => ({
  useShiftOperationalGate: () => ({ ensureShiftWrite: vi.fn() }),
}));
vi.mock('@/components/expenses/EditExpenseModal', () => ({default:()=>null}));
vi.mock('@/components/expenses/ExpenseReceiptPopup', () => ({default:()=>null}));
vi.mock('@/components/shared/ConfirmDialog', () => ({ConfirmDialog:()=>null}));

const employees = [{EmpID:12,EmpName:'أحمد',AdvanceExpINID:15},{EmpID:13,EmpName:'عمر',AdvanceExpINID:16}];
let calls: ReturnType<typeof vi.fn>;
beforeEach(() => {
  session.manager=true;
  window.history.replaceState(null,'','/expenses');
  calls=vi.fn(async (url: unknown, init?: RequestInit) => {
    const path=String(url);
    const response=(data:unknown)=>({ok:true,json:async()=>data});
    if(path==='/api/employees')return response(employees);
    if(path==='/api/expenses/categories')return response([{ExpINID:15,CatName:'مصروف أحمد'},{ExpINID:16,CatName:'مصروف عمر'},{ExpINID:20,CatName:'بوفيه'}]);
    if(path==='/api/admin/employees/12/expense-policy')return response({employeeId:12,allowExpenses:init?.method!=='PATCH'});
    return response([]);
  });
  vi.stubGlobal('fetch',calls);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals()});

describe('employee expense permission from expense entry',()=>{
  it('lets a manager select an employee and stop new expenses without leaving the form',async()=>{
    render(<ExpensesPage/>);
    fireEvent.click(await screen.findByRole('button',{name:'التحكم في مصروفات الموظفين'}));
    await screen.findByRole('option',{name:'أحمد'});
    fireEvent.change(screen.getByLabelText('الموظف لتعديل سياسة المصروفات'),{target:{value:'12'}});
    fireEvent.click(await screen.findByRole('button',{name:'إيقاف المصروفات'}));
    await screen.findByText('المصروفات موقوفة');
    expect(calls.mock.calls.some(([url,init])=>url==='/api/admin/employees/12/expense-policy'&&init?.method==='PATCH'&&init.body===JSON.stringify({allowExpenses:false}))).toBe(true);
    expect(screen.getByRole('button',{name:'حفظ المصروف'})).toBeTruthy();
    expect(calls.mock.calls.some(([url,init])=>url==='/api/expenses'&&init?.method==='POST')).toBe(false);
  });
  it('preselects the uniquely mapped employee from an existing expense category',async()=>{
    render(<ExpensesPage/>);
    fireEvent.click(await screen.findByRole('button',{name:'مصروف أحمد'}));
    fireEvent.click(await screen.findByRole('button',{name:'التحكم في مصروفات الموظفين'}));
    await screen.findByRole('button',{name:'إيقاف المصروفات'});
    expect((screen.getByLabelText('الموظف لتعديل سياسة المصروفات') as HTMLSelectElement).value).toBe('12');
    expect(calls.mock.calls.some(([url])=>url==='/api/admin/employees/12/expense-policy')).toBe(true);
  });
  it('does not present or fetch manager controls for a cashier',async()=>{
    session.manager=false;
    render(<ExpensesPage/>);
    await waitFor(()=>expect(screen.getByText('فئة المصروف')).toBeTruthy());
    expect(screen.queryByRole('button',{name:'التحكم في مصروفات الموظفين'})).toBeNull();
    expect(calls.mock.calls.some(([url])=>url==='/api/employees'||String(url).includes('expense-policy'))).toBe(false);
  });
});
