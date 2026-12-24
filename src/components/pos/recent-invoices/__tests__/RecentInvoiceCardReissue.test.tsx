// @vitest-environment happy-dom
import React from 'react';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import RecentInvoiceCard from '../RecentInvoiceCard';
import type { RecentInvoiceItem } from '@/lib/recentInvoices.types';
afterEach(cleanup);
// Use the component's exact callbacks; replace portal presentation only to avoid synthetic DOM popover limitations.
vi.mock('@/components/ui/dropdown-menu',()=>({
  DropdownMenu:({children}:{children:React.ReactNode})=><>{children}</>,
  DropdownMenuTrigger:({children}:{children:React.ReactNode})=><>{children}</>,
  DropdownMenuContent:({children}:{children:React.ReactNode})=><>{children}</>,
  DropdownMenuItem:({children,onClick}:{children:React.ReactNode;onClick?:()=>void})=><button onClick={onClick}>{children}</button>,
}));
const sale:RecentInvoiceItem={InvID:12128,InvNo:88,InvDate:'2026-12-23',InvTime:null,TotalPrice:800,PaidAmount:800,RemainingAmount:0,Discount:0,PaymentMethodID:1,PaymentMethodName:'Cash',IsSplitPayment:false,ClientID:null,ClientName:null,Phone:null,EmpID:7,EmpName:'Fixture',EmployeeNames:'Fixture',ServiceCount:1,ServicesSummary:'Service'};
it('explicit same-ID menu sends original typed numeric ID to only the reissue callback',()=>{
 const edit=vi.fn(),reissue=vi.fn(),remove=vi.fn();
 render(<RecentInvoiceCard sale={sale} onEditSale={edit} onReissueSale={reissue} onDeleteSale={remove}/>);
 fireEvent.click(screen.getByRole('button',{name:'تصحيح وإعادة إصدار نسخة (نفس الرقم)'}));
 expect(reissue).toHaveBeenCalledExactlyOnceWith(12128);
 expect(edit).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();
});
it('no reissue callback means no action is shown',()=>{
 render(<RecentInvoiceCard sale={sale}/>);
 expect(screen.queryByRole('button',{name:'تصحيح وإعادة إصدار نسخة (نفس الرقم)'})).toBeNull();
});
