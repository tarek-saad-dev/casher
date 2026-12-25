// @vitest-environment happy-dom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import MonthlySalaryPostModal from '@/components/hr/MonthlySalaryPostModal';

vi.mock('@/components/ui/dialog',()=>({
  Dialog:({children,open}:{children:React.ReactNode;open:boolean})=>open?<div>{children}</div>:null,
  DialogContent:({children}:{children:React.ReactNode})=><div>{children}</div>,
  DialogHeader:({children}:{children:React.ReactNode})=><div>{children}</div>,
  DialogTitle:({children}:{children:React.ReactNode})=><h2>{children}</h2>,
  DialogFooter:({children}:{children:React.ReactNode})=><div>{children}</div>,
}));
vi.mock('@/components/ui/select',()=>({
  Select:({children}:{children:React.ReactNode})=><div>{children}</div>,
  SelectContent:({children}:{children:React.ReactNode})=><div>{children}</div>,
  SelectItem:({children}:{children:React.ReactNode})=><div>{children}</div>,
  SelectTrigger:({children}:{children:React.ReactNode})=><div>{children}</div>,
  SelectValue:()=>null,
}));
vi.mock('@/components/ui/button',()=>({
  Button:({children,disabled,onClick}:{children:React.ReactNode;disabled?:boolean;onClick?:()=>void})=><button disabled={disabled} onClick={onClick}>{children}</button>,
}));
vi.mock('@/components/ui/input',()=>({Input:(p:React.InputHTMLAttributes<HTMLInputElement>)=><input {...p}/>}));

const first={empId:1,empName:'موظف أول',amount:1000,status:'new',existingLedgerEntryId:null,existingAmount:null,notes:'QA'};
const second={...first,empId:2,empName:'موظف ثاني',amount:2000};
const preview={success:true,dryRun:true,month:'2026-12',postingDate:'2026-12-31',totalAmount:3000,postedAmount:0,
 counts:{eligible:2,inserted:2,updated:0,alreadyPosted:0,skipped:0,errors:0},rows:[first,second]};
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('monthly salary apply truthful partial result',()=>{
 it('keeps the partial result open, displays actual credits and row error, requires a new preview',async()=>{
  const apply={...preview,dryRun:false,postedAmount:1000,counts:{...preview.counts,inserted:1,errors:1},rows:[first,{...second,status:'error',error:'تغير استحقاق المرتب بعد المعاينة'}]};
  vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>({ok:true,json:async()=>url==='/api/employees'?[]:JSON.parse(String(init?.body)).dryRun?preview:apply})));
  const onSuccess=vi.fn(),onClose=vi.fn();
  render(<MonthlySalaryPostModal open onClose={onClose} defaultMonth="2026-12" dualWriteEnabled onSuccess={onSuccess}/>);
  fireEvent.click(screen.getByRole('button',{name:'معاينة'}));
  await screen.findByText('موظف أول');
  fireEvent.click(screen.getByRole('button',{name:'تنفيذ الترحيل'}));
  await screen.findByText('تغير استحقاق المرتب بعد المعاينة');
  expect(screen.getByText(/تعذر ترحيل 1 موظف/)).toBeInTheDocument();
  expect(screen.getByText(/تم ترحيل:/)).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'تنفيذ الترحيل'})).toBeDisabled();
  expect(onSuccess).not.toHaveBeenCalled();expect(onClose).not.toHaveBeenCalled();
 });
 it('still reports and closes on a successful complete batch',async()=>{
  const apply={...preview,dryRun:false,postedAmount:3000};
  vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>({ok:true,json:async()=>url==='/api/employees'?[]:JSON.parse(String(init?.body)).dryRun?preview:apply})));
  const onSuccess=vi.fn(),onClose=vi.fn();
  render(<MonthlySalaryPostModal open onClose={onClose} defaultMonth="2026-12" dualWriteEnabled onSuccess={onSuccess}/>);
  fireEvent.click(screen.getByRole('button',{name:'معاينة'}));
  await screen.findByText('موظف أول');
  fireEvent.click(screen.getByRole('button',{name:'تنفيذ الترحيل'}));
  await waitFor(()=>expect(onSuccess).toHaveBeenCalledTimes(1));
  expect(onClose).toHaveBeenCalledTimes(1);
 });
});
