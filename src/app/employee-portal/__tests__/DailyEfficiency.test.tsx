// @vitest-environment happy-dom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import DailyEfficiency from '../DailyEfficiency';
import type { EmpLedgerEntryRow } from '@/lib/types/employee-ledger';

afterEach(cleanup);
const day='2026-11-30';
function entry(id:number, entryReason:EmpLedgerEntryRow['entryReason'], amount:number,
 entryDirection:EmpLedgerEntryRow['entryDirection']='credit', entryDate=day):EmpLedgerEntryRow {
 return {id,empId:1,empName:'Test employee',entryDate,entryDirection,entryReason,amount,
 payrollMonth:'2026-11',refType:entryReason==='bonus'?'AdditionalTarget':null,refId:null,cashMoveId:null,
 attendanceId:null,notes:entryReason==='bonus'?'تارجت إضافي بتاريخ '+entryDate:null,isVoided:false,
 voidReason:null,createdByUserId:null,createdAt:entryDate,updatedAt:null,branchId:1,branchCode:'GLEEM',branchName:'جليم'};
}
const money=(n:number)=>new Intl.NumberFormat('ar-EG-u-nu-latn',{maximumFractionDigits:2}).format(n)+' ج.م';
function targetDetails(){
 const target=screen.getByText('التارجت').closest('details');
 if(!target) throw Error('target details missing');
 return target;
}
describe('employee portal daily efficiency additional target',()=>{
 it('shows the existing bonus credit once, in target details and daily net',()=>{
  render(<DailyEfficiency month="2026-11" today={day} attendance={[]} entries={[
   entry(1,'hourly_wage',169.13),entry(2,'bonus',160),entry(3,'advance',250,'debit'),
  ]}/>);
  const target=targetDetails();
  expect(within(target).getByText('+'+money(160))).toBeTruthy();
  expect(within(target).getByText(/تارجت إضافي بتاريخ/)).toBeTruthy();
  expect(within(target).getAllByText(/تارجت إضافي بتاريخ/)).toHaveLength(1);
  expect(screen.getByText('الدخل').parentElement?.textContent).toContain(money(329.13));
  expect(screen.getByText('صافي اليوم').parentElement?.textContent).toContain(money(79.13));
 });
 it('combines target, commission and bonus credits only on the selected day',()=>{
  render(<DailyEfficiency month="2026-11" today={day} attendance={[]} entries={[
   entry(1,'target',50),entry(2,'commission',20),entry(3,'bonus',160),entry(4,'bonus',10),
   entry(5,'bonus',999,'debit'),entry(6,'bonus',70,'credit','2026-11-29'),
  ]}/>);
  expect(within(targetDetails()).getByText('+'+money(240))).toBeTruthy();
  expect(within(targetDetails()).getAllByText(/تارجت إضافي بتاريخ/)).toHaveLength(2);
  fireEvent.click(screen.getByRole('button',{name:'اليوم السابق'}));
  expect(within(targetDetails()).getByText('+'+money(70))).toBeTruthy();
  expect(within(targetDetails()).getAllByText(/تارجت إضافي بتاريخ/)).toHaveLength(1);
 });
});

describe('employee portal month carryover',()=>{
 it('displays outgoing separately from deductions and preserves the daily net',()=>{
  render(<DailyEfficiency month="2026-11" today={day} attendance={[]} entries={[
   entry(1,'hourly_wage',300),
   entry(2,'deduction',20,'debit'),
   {...entry(3,'settlement',100,'debit'),refType:'MonthCarryover:test',notes:'ترحيل صادر'},
  ]}/>);
  expect(screen.getByText('رصيد مرحّل صادر')).toBeTruthy();
  expect(within(screen.getByText('الخصومات').closest('details')!).getByText('−'+money(20))).toBeTruthy();
  expect(screen.getByText('صافي اليوم').parentElement?.textContent).toContain(money(180));
 });
 it('shows incoming carryover without classifying it as salary or target',()=>{
  render(<DailyEfficiency month="2026-11" today={day} attendance={[]} entries={[
   entry(1,'hourly_wage',50),
   {...entry(2,'settlement',100),refType:'MonthCarryover:test',notes:'ترحيل وارد'},
  ]}/>);
  expect(screen.getByText('رصيد مرحّل وارد')).toBeTruthy();
  expect(within(screen.getByText('الأساسي').closest('details')!).getByText('+'+money(50))).toBeTruthy();
  expect(screen.getByText('صافي اليوم').parentElement?.textContent).toContain(money(150));
 });
});
