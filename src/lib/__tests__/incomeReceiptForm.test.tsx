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
  it('reuses the same identity on a failed save but uses a fresh identity for a new equal receipt',async()=>{
    const calls:Array<Record<string,unknown>>=[];
    const network = vi.fn(async (url:string,init?:RequestInit)=>{
      if(url==='/api/incomes/meta')return {ok:true,json:async()=>({categories:[],paymentMethods:[{PaymentID:1,PaymentMethod:'كاش fixture'}],openShift:{ShiftMoveID:99,ShiftName:'Fixture',UserName:'Fixture',NewDay:'2026-12-24T00:00:00.000Z'}})};
      if(init?.method==='POST'){
        calls.push(JSON.parse(String(init.body)));
        return {ok:calls.length!==1,json:async()=>calls.length===1?{error:'Fixture uncertain save'}:{ID:8}};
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
    fireEvent.click(screen.getByRole('button',{name:'حفظ الإيراد'}));
    await waitFor(()=>expect(calls).toHaveLength(2));
    await waitFor(()=>expect(screen.getByLabelText('القيمة (ج.م) *')).toHaveProperty('value',''));
    fill();
    fireEvent.click(screen.getByRole('button',{name:'حفظ الإيراد'}));
    await waitFor(()=>expect(calls).toHaveLength(3));
    expect(calls[0].idempotencyKey).toEqual(expect.any(String));
    expect(calls[0].idempotencyKey).toBe(calls[1].idempotencyKey);
    expect(calls[2].idempotencyKey).not.toBe(calls[0].idempotencyKey);
    for(const call of calls){
      expect(call).not.toHaveProperty('shiftMoveId');
      expect(call).not.toHaveProperty('branchId');
      expect(call).not.toHaveProperty('businessDayId');
      expect(call.amount).toBe(125.25);
      expect(call.invDate).toBe('2026-12-24');
    }
  });
});
