// @vitest-environment happy-dom
import React from 'react';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import DeleteInvoiceDialog from '@/components/sales/DeleteInvoiceDialog';
const h=vi.hoisted(()=>({send:vi.fn(async()=>({success:true,auditId:99,message:'ok'}))}));
vi.mock('@/lib/deleteSalesInvoice',()=>({deleteSalesInvoice:h.send}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();h.send.mockClear();});
const button=()=>screen.getByRole('button',{name:'مسح الفاتورة'}) as HTMLButtonElement;
function setup(paymentAllocations:unknown[]){
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({paymentAllocations})})));
  const onSuccess=vi.fn();
  render(<DeleteInvoiceDialog target={{invId:12128}} onClose={()=>{}} onSuccess={onSuccess}/>);
  return onSuccess;
}
describe('cashier correction confirmation UI',()=>{
 it('blocks paid cancellation until actual return explicitly confirmed, sends exact evidence',async()=>{
   const success=setup([{PaymentMethodID:2,PaymentMethodName:'فيزا',PayValue:800}]);
   expect(button().disabled).toBe(true);
   await screen.findByText('فيزا: 800.00');
   fireEvent.change(screen.getByRole('textbox'),{target:{value:'رد العميل'}});
   expect(button().disabled).toBe(true);
   fireEvent.click(screen.getByRole('checkbox'));
   expect(button().disabled).toBe(false);
   fireEvent.click(button());
   await waitFor(()=>expect(success).toHaveBeenCalledWith(12128));
   expect(h.send).toHaveBeenCalledWith(12128,'رد العميل',{refundConfirmed:true,refundAllocations:[{paymentMethodId:2,amount:800}]});
 });
 it('unpaid cancellation never invents return or payment',async()=>{
   const success=setup([]);
   await screen.findByText(/لا توجد دفعات مسجلة/);
   expect(screen.queryByRole('checkbox')).toBeNull();
   fireEvent.change(screen.getByRole('textbox'),{target:{value:'إلغاء غير محصلة'}});
   fireEvent.click(button());
   await waitFor(()=>expect(success).toHaveBeenCalledWith(12128));
   expect(h.send).toHaveBeenCalledWith(12128,'إلغاء غير محصلة',undefined);
 });
 it('fails closed if receipt preview unavailable',async()=>{
   vi.stubGlobal('fetch',vi.fn(async()=>({ok:false,json:async()=>({})})));
   render(<DeleteInvoiceDialog target={{invId:12128}} onClose={()=>{}} onSuccess={()=>{}}/>);
   await screen.findByText('تعذر قراءة تحصيل الفاتورة');
   fireEvent.change(screen.getByRole('textbox'),{target:{value:'سبب'}});
   expect(button().disabled).toBe(true);
   expect(h.send).not.toHaveBeenCalled();
 });
});
