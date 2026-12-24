// @vitest-environment happy-dom
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
vi.mock('@/components/ui/dialog',()=>({Dialog:({children}:React.PropsWithChildren)=>children,DialogContent:({children}:React.PropsWithChildren)=><div>{children}</div>,DialogHeader:({children}:React.PropsWithChildren)=>children,DialogTitle:({children}:React.PropsWithChildren)=><h2>{children}</h2>}));
vi.mock('@/components/ui/button',()=>({Button:({children,disabled,onClick}:React.PropsWithChildren<{disabled?:boolean;onClick?:()=>void}>)=><button type="button" disabled={disabled} onClick={onClick}>{children}</button>}));
vi.mock('@/components/ui/input',()=>({Input:(props:React.InputHTMLAttributes<HTMLInputElement>)=><input {...props}/>}));
vi.mock('@/components/ui/select',()=>({Select:({children,value,onValueChange,disabled}:React.PropsWithChildren<{value:string;onValueChange:(v:string)=>void;disabled?:boolean}>)=><select value={value} onChange={e=>onValueChange(e.target.value)} disabled={disabled}>{children}</select>,SelectTrigger:({children}:React.PropsWithChildren)=>children,SelectContent:({children}:React.PropsWithChildren)=>children,SelectValue:({placeholder}:{placeholder:string})=><option value="">{placeholder}</option>,SelectItem:({children,value}:React.PropsWithChildren<{value:string}>)=><option value={value}>{children}</option>}));
vi.mock('@/lib/businessDate',()=>({getCairoMonthCloseAwareDate:()=> '2026-10-15'}));
import EmployeeInterBranchSettlementModal from '../EmployeeInterBranchSettlementModal';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('requires actual cash confirmation and payment method; retry carries same command key',async()=>{
const source={branchId:1,branchCode:'CAMP_CAESAR',branchName:'Camp',balance:3000},dest={branchId:2,branchCode:'GLEEM',branchName:'Gleem',balance:-800};
const pair={source,dest,maxAmount:800,suggestedAmount:800,projection:{totalBefore:2200}};
let posts=0;const bodies:any[]=[];
vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
if(init?.method==='POST'){bodies.push(JSON.parse(String(init.body)));posts++;return posts===1?Response.json({error:'retry test'},{status:500}):Response.json({amount:800,totalAfter:2200});}
if(url.includes('/api/incomes/meta'))return Response.json({paymentMethods:[{PaymentID:5,PaymentMethod:'Cash'}]});
if(url.includes('list=1'))return Response.json({settlements:[]});
return Response.json({pairs:[pair],selected:pair});
}));
const employee={empId:10,empName:'fixture'},success=vi.fn();
const view=render(<EmployeeInterBranchSettlementModal open employee={employee} payrollMonth="2026-10" dualWriteEnabled onClose={vi.fn()} onSuccess={success}/>);
const next=await screen.findByRole('button',{name:'متابعة'});
await waitFor(()=>expect(screen.getAllByRole('combobox')).toHaveLength(2));
expect((next as HTMLButtonElement).disabled).toBe(true);
fireEvent.change(screen.getAllByRole('combobox')[1],{target:{value:'5'}});
expect((next as HTMLButtonElement).disabled).toBe(true);
fireEvent.click(screen.getByRole('checkbox'));
await waitFor(()=>expect((next as HTMLButtonElement).disabled).toBe(false));
expect(view.container.querySelector('input[type=date]')?.hasAttribute('readonly')).toBe(true);
fireEvent.click(next);fireEvent.click(screen.getByRole('button',{name:/تأكيد التسوية/}));
await screen.findByText('retry test');
expect(bodies[0]).toMatchObject({empId:10,sourceBranchId:1,destBranchId:2,settlementType:'cash_transfer',cashConfirmed:true,paymentMethodId:5,amount:800});
expect(typeof bodies[0].idempotencyKey).toBe('string');
fireEvent.click(screen.getByRole('button',{name:'متابعة'}));fireEvent.click(screen.getByRole('button',{name:/تأكيد التسوية/}));
await waitFor(()=>expect(success).toHaveBeenCalled());expect(bodies[1]).toEqual(bodies[0]);
});
