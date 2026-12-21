// @vitest-environment happy-dom
import React,{useState} from 'react';
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import PosInvoicePanel,{PosInvoiceSaveActions} from '@/components/pos/PosInvoicePanel';
import MobileInvoiceSheet from '@/components/pos/mobile/MobileInvoiceSheet';
import {useCutClubVoucherPreview} from '@/hooks/useCutClubVoucherPreview';
import type {SaleState,SaleTotals} from '@/lib/types';
// Happy DOM has no viewport.getAnimations; scroll layout is not under test.
// Keep CartPanel, invoice, payment controls, and the preview hook real.
vi.mock('@/components/ui/scroll-area',()=>({ScrollArea:({children}:{children:React.ReactNode})=><div>{children}</div>}));
const initial:SaleState={
  customer:{ClientID:7,Name:'Fixture client',Mobile:null,BirthDate:null,Address:null,RegisterDate:null,Notes:null,CameFrom:null,CameFromDetails:null,ReferralCode:null},
  barber:null,items:[{id:'line-1',ProID:39,ProName:'Haircut',EmpID:7,EmpName:'Fixture barber',SPrice:200,Bonus:20,Qty:1,Dis:0,DisVal:0,SPriceAfterDis:200}],
  discountPercent:0,discountValue:0,paymentMethodId:1,paymentAllocations:[{paymentMethodId:1,amount:100},{paymentMethodId:2,amount:100}],notes:'',shiftMoveId:13,
};
const baseTotals:SaleTotals={totalQty:1,subTotal:200,lineDiscountValue:0,headerDiscountValue:0,discountValue:0,taxValue:0,grandTotal:200,totalBonus:20};
function Fixture({mobile,onSave}:{mobile:boolean;onSave:()=>void}){
  const [code,setCode]=useState('');
  const [split,setSplit]=useState(true);
  const [base,setBase]=useState(initial);
  const eligible=!!base.items.length&&/^[A-Z0-9-]{6,100}$/.test(code);
  const current=useCutClubVoucherPreview({key:JSON.stringify([code,base.items.map(i=>i.id)]),eligible,clientId:7,code,serviceId:39,originalPrice:200});
  const applied=!!current.quote;
  const state=applied?{...base,items:base.items.map(i=>({...i,Dis:100,DisVal:200,SPriceAfterDis:0})),paymentAllocations:[]}:base;
  const totals=applied?{...baseTotals,lineDiscountValue:200,discountValue:200,grandTotal:0}:baseTotals;
  const props={
    state,totals,barbers:[{EmpID:7,EmpName:'Fixture barber'}],paymentMethods:[{ID:1,Name:'كاش'},{ID:2,Name:'فيزا'}],
    splitPaymentActive:split,setSplitPaymentActive:setSplit,saveError:'',saving:false,
    onRemove:()=>setBase(s=>({...s,items:[]})),onUpdateItem:()=>{},onDiscountPercentChange:()=>{},onDiscountValueChange:()=>{},onPaymentMethodSelect:()=>{},onPaymentAllocationsChange:()=>{},onSave,
    stagingRewardVoucher:{value:code,disabled:false,applied,busy:current.busy,canPreview:eligible,error:current.error?.message,
      onChange:(v:string)=>{current.cancel();setCode(v);},onPreview:()=>void current.preview()},
  };
  return mobile?<MobileInvoiceSheet open onClose={()=>{}} {...props}/>:<><PosInvoicePanel {...props}/><PosInvoiceSaveActions saving={false} disabled={!state.items.length||!!code&&(!applied||current.busy)} onSave={onSave}/></>;
}
const save=()=>screen.getByRole('button',{name:'حفظ (F9)'}) as HTMLButtonElement;
const input=()=>screen.getByLabelText('كود قسيمة CUT CLUB للتجربة');
const cancel=()=>screen.getAllByRole('button',{name:'إلغاء'}).find(b=>b.closest('.border-dashed'))!;
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe.each([false,true])('cashier voucher component interactions (mobile=%s)',mobile=>{
  it('keeps save blocked until quote, hides payment when applied, restores split when cancelled',async()=>{
    const onSave=vi.fn();let resolve!:(r:Response)=>void;
    vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(r=>{resolve=r;})));
    render(<Fixture mobile={mobile} onSave={onSave}/>);
    expect(save().disabled).toBe(false);
    expect(screen.getByText('دفع مختلط')).toBeTruthy();
    fireEvent.change(input(),{target:{value:'CUT-AAAAAA'}});
    expect(save().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'تحقق من القسيمة'}));
    expect(save().disabled).toBe(true);
    expect(screen.getByRole('button',{name:'جاري التحقق…'})).toBeTruthy();
    await act(async()=>{resolve(new Response(JSON.stringify({serviceId:39,originalPrice:200}),{status:200}));});
    expect(screen.getByText('CUT CLUB — لا يوجد مبلغ للتحصيل')).toBeTruthy();
    expect(screen.queryByText('دفع مختلط')).toBeNull();
    expect(screen.queryByText('عمولة خدمات عرض ديسمبر: صفر')).toBeNull();
    expect(screen.getByText('إجمالي البونص')).toBeTruthy();
    expect((screen.getByTitle('ألغِ قسيمة CUT CLUB لتعديل الخدمة') as HTMLButtonElement).disabled).toBe(true);
    expect(save().disabled).toBe(false);
    fireEvent.click(save());expect(onSave).toHaveBeenCalledTimes(1);
    fireEvent.click(cancel());
    expect(screen.getByText('دفع مختلط')).toBeTruthy();
    expect(screen.queryByText('CUT CLUB — لا يوجد مبلغ للتحصيل')).toBeNull();
    expect((screen.getByTitle('تعديل الحلاق / الخصم') as HTMLButtonElement).disabled).toBe(false);
    expect(save().disabled).toBe(false);
  });
  it('allows cancel while request is pending and ignores the late successful response',async()=>{
    let resolve!:(r:Response)=>void;
    vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(r=>{resolve=r;})));
    render(<Fixture mobile={mobile} onSave={()=>{}}/>);
    fireEvent.change(input(),{target:{value:'CUT-AAAAAA'}});
    fireEvent.click(screen.getByRole('button',{name:'تحقق من القسيمة'}));
    fireEvent.click(cancel());
    expect(save().disabled).toBe(false);
    await act(async()=>{resolve(new Response(JSON.stringify({serviceId:39,originalPrice:200}),{status:200}));});
    expect(screen.queryByText('CUT CLUB — لا يوجد مبلغ للتحصيل')).toBeNull();
    expect(screen.getByText('دفع مختلط')).toBeTruthy();
  });
});
