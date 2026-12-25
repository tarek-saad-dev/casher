// @vitest-environment happy-dom
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
vi.mock('@/components/ui/dialog',()=>({Dialog:({children}:React.PropsWithChildren)=>children,DialogContent:({children}:React.PropsWithChildren)=><div>{children}</div>,DialogHeader:({children}:React.PropsWithChildren)=>children,DialogTitle:({children}:React.PropsWithChildren)=><h2>{children}</h2>,DialogDescription:({children}:React.PropsWithChildren)=><p>{children}</p>}));
vi.mock('@/components/ui/button',()=>({Button:({children,disabled,onClick}:React.PropsWithChildren<{disabled?:boolean;onClick?:()=>void}>)=><button type="button" disabled={disabled} onClick={onClick}>{children}</button>}));
vi.mock('@/components/ui/input',()=>({Input:(props:React.InputHTMLAttributes<HTMLInputElement>)=><input {...props}/>}));
vi.mock('@/components/ui/select',()=>({Select:({children,value,onValueChange,disabled}:React.PropsWithChildren<{value:string;onValueChange:(v:string)=>void;disabled?:boolean}>)=><select value={value} onChange={e=>onValueChange(e.target.value)} disabled={disabled}>{children}</select>,SelectTrigger:({children}:React.PropsWithChildren)=>children,SelectContent:({children}:React.PropsWithChildren)=>children,SelectValue:({placeholder}:{placeholder:string})=><option value="">{placeholder}</option>,SelectItem:({children,value}:React.PropsWithChildren<{value:string}>)=><option value={value}>{children}</option>}));
vi.mock('@/lib/businessDate',()=>({getCairoCalendarDate:()=> '2026-12-24'}));
import EmployeeMonthCarryoverModal from '../EmployeeMonthCarryoverModal';
afterEach(()=>{cleanup();vi.unstubAllGlobals()});
it('requires explicit source invoice and confirmation; retry preserves command key',async()=>{
 const requests:any[]=[];let posts=0;
 const projection={amount:6,sourceBefore:20,sourceAfter:14,destinationBefore:0,destinationAfter:6,totalAfter:20};
 vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
   if(init?.method==='POST'){requests.push(JSON.parse(String(init.body)));return ++posts===1?Response.json({error:'retry'},{status:500}):Response.json({amount:6})}
   const selected=url.includes('creditPostingId=51');return Response.json({empName:'Fixture',sourceBalance:20,destinationBalance:0,projection:selected?projection:null,executionEnabled:true,options:[{postingId:51,invoiceId:100,date:'2026-12-20',remainingMinor:600}],selectedRemainingMinor:selected?600:undefined});
 }));
 const success=vi.fn();render(<EmployeeMonthCarryoverModal open onClose={vi.fn()} onSuccess={success} defaultMonth="2026-12" defaultEmpId={3} defaultBranchId={7} productEligibleBranchIds={[7]} employees={[{EmpID:3,EmpName:'Fixture'}]} branches={[{branchId:7,branchName:'Fixture'}]}/>);
 fireEvent.click(screen.getByRole('button',{name:'تارجت منتجات'}));fireEvent.click(screen.getByRole('button',{name:'معاينة الترحيل'}));
 fireEvent.click(await screen.findByRole('button',{name:/فاتورة #100/}));fireEvent.click(screen.getByRole('button',{name:'معاينة الترحيل'}));
 const confirm=await screen.findByRole('button',{name:'تأكيد ترحيل المستحقات'});expect((confirm as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(confirm);await screen.findByText('retry');
 expect(requests[0]).toMatchObject({purpose:'product',creditPostingId:51,expectedRemainingMinor:600,amount:6,sourceMonth:'2026-12',destinationMonth:'2027-01'});
 fireEvent.click(confirm);await waitFor(()=>expect(success).toHaveBeenCalled());expect(requests[1]).toEqual(requests[0]);
});

it('hides product rollover for a branch outside the signed permission set',()=>{
 render(<EmployeeMonthCarryoverModal open onClose={vi.fn()} onSuccess={vi.fn()} defaultMonth="2026-12" defaultEmpId={3} defaultBranchId={7} productEligibleBranchIds={[8]} employees={[{EmpID:3,EmpName:'Fixture'}]} branches={[{branchId:7,branchName:'Fixture'}]}/>);
 expect(screen.queryByRole('button',{name:'تارجت منتجات'})).toBeNull();
});
