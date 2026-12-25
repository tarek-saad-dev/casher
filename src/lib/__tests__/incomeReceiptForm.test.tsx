// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import IncomePage from '@/app/income/new/page';

vi.mock('@/components/shared/PageHeader',()=>({default:()=>null}));
vi.mock('@/components/shared/ConfirmDialog',()=>({ConfirmDialog:()=>null}));
vi.mock('@/components/shared/KpiCard',()=>({default:()=>null}));

describe('income form sends one stable receipt identity per attempt',()=>{
  afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
  it('retains an ambiguous request identity even after changing input, and uses a fresh identity after success',async()=>{
    const calls:Array<Record<string,unknown>>=[];
    const network = vi.fn(async (url:string,init?:RequestInit)=>{
      if(url==='/api/incomes/meta')return {ok:true,json:async()=>({categories:[],paymentMethods:[{PaymentID:1,PaymentMethod:'كاش fixture'}],openShift:{ShiftMoveID:99,BranchID:7,ShiftName:'Fixture',UserName:'Fixture',NewDay:'2026-12-24T00:00:00.000Z'}})};
      if(init?.method==='POST'){
        calls.push(JSON.parse(String(init.body)));
        return {ok:calls.length>2,json:async()=>calls.length===1?{error:'Fixture uncertain save'}:calls.length===2?{error:'Fixture request conflict'}:{ID:8}};
      }
      return {ok:true,json:async()=>({items:[],summary:null})};
    });
    vi.stubGlobal('fetch',network);
    render(<IncomePage />);
    await waitFor(()=>expect(screen.getByLabelText('طريقة الدفع *').textContent).toContain('كاش fixture'));
    const dateInput=screen.getByLabelText('التاريخ *');
    expect(dateInput).toHaveProperty('readOnly',true);
    expect(dateInput).toHaveProperty('value','2026-12-24');
    const fill=()=> {
      fireEvent.click(screen.getByRole('button',{name:'إيراد للمحل'}));
      fireEvent.change(screen.getByLabelText('القيمة (ج.م) *'),{target:{value:'125.25'}});
      fireEvent.change(screen.getByLabelText('طريقة الدفع *'),{target:{value:'1'}});
    };
    fill();
    fireEvent.click(screen.getByRole('button',{name:'حفظ الإيراد'}));
    await screen.findByText('Fixture uncertain save');
    fireEvent.change(screen.getByLabelText('القيمة (ج.م) *'),{target:{value:'125.26'}});
    fireEvent.click(screen.getByRole('button',{name:'حفظ الإيراد'}));
    await screen.findByText('Fixture request conflict');
    fireEvent.change(screen.getByLabelText('القيمة (ج.م) *'),{target:{value:'125.25'}});
    fireEvent.click(screen.getByRole('button',{name:'حفظ الإيراد'}));
    await waitFor(()=>expect(calls).toHaveLength(3));
    await waitFor(()=>expect(screen.getByLabelText('القيمة (ج.م) *')).toHaveProperty('value',''));
    fill();
    fireEvent.click(screen.getByRole('button',{name:'حفظ الإيراد'}));
    await waitFor(()=>expect(calls).toHaveLength(4));
    expect(calls[0].idempotencyKey).toEqual(expect.any(String));
    expect(calls[0].idempotencyKey).toBe(calls[1].idempotencyKey);
    expect(calls[2].idempotencyKey).toBe(calls[0].idempotencyKey);
    expect(calls[3].idempotencyKey).not.toBe(calls[0].idempotencyKey);
    expect(calls.map(call=>call.amount)).toEqual([125.25,125.26,125.25,125.25]);
    for(const call of calls){
      expect(call).not.toHaveProperty('shiftMoveId');
      expect(call).not.toHaveProperty('branchId');
      expect(call).not.toHaveProperty('businessDayId');
      expect(call.invDate).toBe('2026-12-24');
      expect(call.expectedBranchId).toBe(7);
      expect(call.expectedShiftMoveId).toBe(99);
    }
  });
});
