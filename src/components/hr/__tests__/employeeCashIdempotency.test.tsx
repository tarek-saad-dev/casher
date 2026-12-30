// @vitest-environment happy-dom
import {describe,it,expect,vi,afterEach} from 'vitest';
import {render,fireEvent,screen,waitFor,cleanup} from '@testing-library/react';
import type {ReactNode} from 'react';
import type {CartItem,PaymentMethod} from '@/lib/types';
import TipsModal from '@/components/pos/TipsModal';
import EmployeeAdditionalTargetModal from '@/components/hr/EmployeeAdditionalTargetModal';
import EmployeeFundingModal from '@/components/hr/EmployeeFundingModal';

vi.mock('@/components/ui/dialog',()=>({
 Dialog:({open,children}:{open:boolean;children:ReactNode})=>open?<div>{children}</div>:null,
 DialogContent:({children}:{children:ReactNode})=><div>{children}</div>,
 DialogHeader:({children}:{children:ReactNode})=><div>{children}</div>,
 DialogTitle:({children}:{children:ReactNode})=><h2>{children}</h2>,
}));
vi.mock('@/components/ui/select',()=>({
 Select:({value,onValueChange,children,disabled}:{value:string;onValueChange:(v:string)=>void;children:ReactNode;disabled?:boolean})=><select value={value} onChange={e=>onValueChange(e.target.value)} disabled={disabled}><option value="">اختر</option>{children}</select>,
 SelectTrigger:()=>null,SelectValue:()=>null,
 SelectContent:({children}:{children:ReactNode})=><>{children}</>,
 SelectItem:({value,children}:{value:string;children:ReactNode})=><option value={value}>{children}</option>,
}));
vi.mock('@/components/expenses/ExpensePaymentMethodPicker',()=>({default:()=>null}));
type Recorded={key:string;body:string;header:string};
function expectStable(calls:Recorded[]){
 expect(calls).toHaveLength(3);
 expect(calls[0].key).toMatch(/^[0-9a-f-]{36}$/i);
 expect(calls[1].key).toBe(calls[0].key);expect(calls[1].body).toBe(calls[0].body);
 expect(calls[2].key).not.toBe(calls[0].key);
 expect(calls.every(x=>x.header===x.key)).toBe(true);
}
function recorder(type:'tip'|'funding'|'target',calls:Recorded[]){
 return vi.fn(async(url:RequestInfo|URL,init?:RequestInit)=>{
  if(init?.method!=='POST'){
    const data=type==='target'?{dayTargetTotal:0,monthTargetTotal:0,dayTargetEarned:0,dayAdditionalTarget:0,empName:'QA',branchCode:'GLEEM'}:String(url).includes('/api/incomes/meta')?{paymentMethods:[{PaymentID:1,PaymentMethod:'Cash'}]}:{balance:0};
    return {ok:true,status:200,json:async()=>data} as Response;
  }
  const body=String(init.body),key=JSON.parse(body).idempotencyKey;
  const header=new Headers(init.headers).get('idempotency-key')??'';
  calls.push({key,body,header});
  if(calls.length===1)throw new Error('network lost');
  const data=type==='target'?{empName:'QA',amountAdded:100,newDayTargetTotal:100}:type==='tip'?{employeeName:'QA',tipAmount:15,ledgerDualWrite:true,tipWhatsApp:false}:{employeeName:'QA',amount:75,newBalance:75};
  return {ok:true,status:200,json:async()=>data} as Response;
 });
}
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('mounted payment forms keep one intent across uncertain network and renew after close',()=>{
 it('POS tips reuses key on submit retry and renews per reopened modal',async()=>{
  const records:Recorded[]=[];vi.stubGlobal('fetch',recorder('tip',records));
  const onClose=vi.fn(),onTipComplete=vi.fn(),items=[{EmpID:7,EmpName:'QA',SPrice:200,Qty:1}] as CartItem[],paymentMethods=[{ID:1,Name:'Cash'}] as PaymentMethod[];
  const props={onClose,onTipComplete,items,paymentMethods,invoiceTotal:200,defaultPaymentMethodId:1};
  const view=render(<TipsModal {...props} open/>);
  const submit=async()=>{fireEvent.change(screen.getByPlaceholderText('مثال: 250'),{target:{value:'215'}});fireEvent.click(screen.getByRole('button',{name:'تسجيل التبس'}));};
  await submit();await screen.findByText('network lost');fireEvent.click(screen.getByRole('button',{name:'تسجيل التبس'}));await waitFor(()=>expect(onTipComplete).toHaveBeenCalledTimes(1));
  view.rerender(<TipsModal {...props} open={false}/>);view.rerender(<TipsModal {...props} open/>);await submit();await waitFor(()=>expect(onTipComplete).toHaveBeenCalledTimes(2));expectStable(records);
 });
 it('employee funding reuses request key after failure and renews on next deliberate modal',async()=>{
  const records:Recorded[]=[];vi.stubGlobal('fetch',recorder('funding',records));
  const onClose=vi.fn(),onSuccess=vi.fn(),employees=[{EmpID:7,EmpName:'QA'}];const props={onClose,onSuccess,employees,dualWriteEnabled:true,defaultDate:'2026-12-25'};
  const view=render(<EmployeeFundingModal {...props} open/>);
  const submit=async()=>{await screen.findByRole('option',{name:'Cash'});const selects=screen.getAllByRole('combobox');fireEvent.change(selects[0],{target:{value:'7'}});fireEvent.change(selects[1],{target:{value:'1'}});fireEvent.change(screen.getByPlaceholderText('0.00'),{target:{value:'75'}});fireEvent.click(screen.getByRole('button',{name:'تأكيد التمويل'}));};
  await submit();await screen.findByText('network lost');fireEvent.click(screen.getByRole('button',{name:'تأكيد التمويل'}));await waitFor(()=>expect(onSuccess).toHaveBeenCalledTimes(1));
  view.rerender(<EmployeeFundingModal {...props} open={false}/>);view.rerender(<EmployeeFundingModal {...props} open/>);await submit();await waitFor(()=>expect(onSuccess).toHaveBeenCalledTimes(2));expectStable(records);
 });

 it('additional target keeps hidden key across network loss and renews for next intended noncash credit',async()=>{
  const records:Recorded[]=[];vi.stubGlobal('fetch',recorder('target',records));
  const onClose=vi.fn(),onSuccess=vi.fn(),employees=[{EmpID:7,EmpName:'QA'}],branches=[{branchId:1,branchCode:'GLEEM',branchName:'Gleem'}];
  const props={onClose,onSuccess,employees,branches,dualWriteEnabled:true,defaultEmpId:7,defaultBranchId:1,defaultDate:'2026-12-25'};
  const view=render(<EmployeeAdditionalTargetModal {...props} open/>);
  const submit=async()=>{fireEvent.change(screen.getByPlaceholderText('مثلاً 100'),{target:{value:'100'}});await waitFor(()=>expect((screen.getByRole('button',{name:'إضافة التارجت'}) as HTMLButtonElement).disabled).toBe(false));fireEvent.click(screen.getByRole('button',{name:'إضافة التارجت'}));};
  await submit();await screen.findByText('network lost');fireEvent.click(screen.getByRole('button',{name:'إضافة التارجت'}));await waitFor(()=>expect(onSuccess).toHaveBeenCalledTimes(1));
  view.rerender(<EmployeeAdditionalTargetModal {...props} open={false}/>);view.rerender(<EmployeeAdditionalTargetModal {...props} open/>);await submit();await waitFor(()=>expect(onSuccess).toHaveBeenCalledTimes(2));expectStable(records);
 });
});
