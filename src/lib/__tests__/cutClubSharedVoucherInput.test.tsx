// @vitest-environment happy-dom
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {useState,type ComponentProps,type ReactNode} from 'react';
vi.mock('@/components/pos/CartPanel',()=>({default:()=>null}));
vi.mock('@/components/pos/InvoiceSummary',()=>({default:({discountLocked}:{discountLocked:boolean})=><span data-testid="discount-lock">{String(discountLocked)}</span>}));
vi.mock('@/components/pos/DecemberReception',()=>({default:()=>null}));
vi.mock('@/components/pos/PermanentReferralControls',()=>({default:()=>null}));
vi.mock('@/components/pos/PaymentMethodSelect',()=>({default:()=>null}));
vi.mock('@/components/pos/SplitPaymentInput',()=>({default:()=>null}));
vi.mock('@/components/pos/mobile/MobileBottomSheet',()=>({default:({open,children}:{open:boolean;children:ReactNode})=>open?<>{children}</>:null}));
import PosInvoicePanel from '@/components/pos/PosInvoicePanel';
import MobileInvoiceSheet from '@/components/pos/mobile/MobileInvoiceSheet';
const label='كود قسيمة CUT CLUB للتجربة';
const props={
  state:{customer:{ClientID:7},items:[],paymentAllocations:[],discountPercent:0,discountValue:0},
  totals:{grandTotal:100},barbers:[],paymentMethods:[],splitPaymentActive:false,saveError:'',saving:false,
  onRemove:vi.fn(),onUpdateItem:vi.fn(),onDiscountPercentChange:vi.fn(),onDiscountValueChange:vi.fn(),
  onPaymentMethodSelect:vi.fn(),onPaymentAllocationsChange:vi.fn(),onSave:vi.fn(),setSplitPaymentActive:vi.fn(),
} as unknown as ComponentProps<typeof PosInvoicePanel>;
afterEach(cleanup);
// The full control also carries preview state; these cases only exercise the shared input.
const ctl=(c:{value:string;disabled:boolean;onChange:(value:string)=>void})=>({applied:false,busy:false,canPreview:false,onPreview:vi.fn(),...c});
describe('shared staging reward voucher on desktop and mobile invoice',()=>{
  it('does not expose the input without approved server-controlled props or selected customer',()=>{
    const {rerender}=render(<PosInvoicePanel {...props}/>);
    expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
    rerender(<PosInvoicePanel {...props} state={{...props.state,customer:null}} stagingRewardVoucher={ctl({value:'',disabled:false,onChange:vi.fn()})}/>);
    expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  });
  it('passes one controlled value through both layouts with separate accessible IDs',()=>{
    function Fixture(){
      const [value,setValue]=useState('');
      const shared={...props,stagingRewardVoucher:ctl({value,disabled:false,onChange:setValue})};
      return <><PosInvoicePanel {...shared}/><MobileInvoiceSheet {...shared} open onClose={()=>{}}/></>;
    }
    render(<Fixture/>);
    const inputs=screen.getAllByLabelText(label);
    expect(inputs).toHaveLength(2);expect(inputs[0].id).not.toBe(inputs[1].id);
    fireEvent.change(inputs[1],{target:{value:'CUT-TEST'}});
    expect(inputs[0]).toHaveValue('CUT-TEST');
    expect(inputs[1]).toHaveValue('CUT-TEST');
    for(const lock of screen.getAllByTestId('discount-lock'))expect(lock).toHaveTextContent('true');
    fireEvent.change(inputs[0],{target:{value:''}});
    expect(inputs[1]).toHaveValue('');
    for(const lock of screen.getAllByTestId('discount-lock'))expect(lock).toHaveTextContent('false');
  });
  it('locks the control during save or conflicting offer',()=>{
    const control=ctl({value:'',disabled:true,onChange:vi.fn()});
    const {rerender}=render(<MobileInvoiceSheet {...props} open onClose={()=>{}} stagingRewardVoucher={control}/>);
    expect(screen.getByLabelText(label)).toBeDisabled();
    rerender(<MobileInvoiceSheet {...props} saving open onClose={()=>{}} stagingRewardVoucher={{...control,disabled:false}}/>);
    expect(screen.getByLabelText(label)).toBeDisabled();
  });
});
