'use client';
import type {UnifiedPosVoucher} from '@/lib/referrals/posUnifiedWallet';
import {useState} from 'react';
import {CheckCircle2, ChevronDown, Gift} from 'lucide-react';
import type {DynamicReferralFinancialQuote} from '@/lib/referrals/dynamicPosPreviewContract';
import {Button} from '@/components/ui/button';
import PosReferralPreview from './PosReferralPreview';
import PosReferralRewardWallet from './PosReferralRewardWallet';
import PosOwnReferralCode from './PosOwnReferralCode';
import PosCutClubGems from './PosCutClubGems';
import PosReferralTree from './PosReferralTree';
export type PermanentReferralControlProps={
  active:boolean;stale:boolean;canApply:boolean;code:string|null;voucherId:number|null;walletEnabled:boolean;
  /** Why the referral can't be applied to this invoice right now, in words for the cashier. */
  blockReason?:string|null;
  /** Let the cashier pick the friend by phone or name (no code typing). */
  findReferrer?:boolean;
  /** The friend's code already saved on the customer's record, filled in by itself. */
  suggestedCode?:string|null;
  creditMinor?:number;unified?:{readOnly?:boolean;stagingPilot?:boolean;subtotalMinor:number;onVoucher:(voucher:UnifiedPosVoucher,clientId:number)=>void;onCredit:(minor:number,clientId:number)=>void};
  percent?:number;dynamic?:{readOnly?:boolean;stagingPilot?:boolean;key:string;items:{proId:number;sPrice:number;qty:number;bonus:number}[];onApply:(code:string,clientId:number,quote:DynamicReferralFinancialQuote)=>void};
  onCode:(code:string,clientId:number)=>void;onVoucher:(voucherId:number,clientId:number)=>void;onClear:()=>void;
};
export default function PermanentReferralControls(p:PermanentReferralControlProps&{clientId:number|null;saving:boolean}){
  const [open,setOpen]=useState(false);
  if(p.active)return <section className={`rounded-xl border-2 p-3 space-y-2 ${p.stale?'border-warning/60 bg-warning-soft':'border-success/60 bg-success-soft'}`} dir="rtl" aria-label="خصم الإحالة المطبق">
    <p className={`flex items-center gap-2 text-base font-bold ${p.stale?'text-warning':'text-success'}`}>
      <CheckCircle2 className="h-5 w-5" aria-hidden="true"/>
      {p.stale?'الفاتورة اتغيرت — أعد فحص الإحالة':p.creditMinor?'رصيد الإحالة '+(p.creditMinor/100)+' ج.م مطبّق':p.code?'خصم الإحالة '+(p.percent??50)+'% مطبّق':'مكافأة الإحالة '+(p.percent??20)+'% مطبّقة'}
    </p>
    {p.code&&!p.stale&&<p className="text-xs leading-5">العميل جه بكود صاحبه. احفظ الفاتورة بطريقة دفع واحدة، وصاحب الكود هياخد مكافأته وشجرته هتكبر أول ما الفاتورة تتدفع.</p>}
    {!p.code&&!p.stale&&<p className="text-xs text-muted-foreground">الخصم على المسودة؛ التأكيد النهائي عند حفظ الفاتورة.</p>}
    <Button type="button" variant="outline" className="w-full bg-background" disabled={p.saving} onClick={p.onClear}>إلغاء خصم الإحالة</Button>
  </section>;
  if(!p.clientId)return <section dir="rtl" data-testid="pos-referral-needs-client"
    className="flex items-center gap-2 rounded-xl border-2 border-dashed border-success/40 px-3 py-2 text-sm text-muted-foreground">
    <Gift className="h-4 w-4 text-success" aria-hidden="true"/>جاي من طرف صاحب؟ اختار العميل الأول، وبعدها دوّر على صاحبه برقمه أو اسمه.
  </section>;
  return <section dir="rtl" className="space-y-2" key={p.dynamic?.key??p.clientId}>
    <PosReferralPreview clientId={p.clientId} canApply={p.canApply&&!p.saving} blockReason={p.blockReason??null} findReferrer={!!p.findReferrer} suggestedCode={p.suggestedCode??null} onApply={p.dynamic?undefined:p.onCode} dynamic={p.dynamic}/>
    <Button type="button" variant="outline" className="w-full justify-between" disabled={p.saving} onClick={()=>setOpen(v=>!v)} aria-expanded={open}>
      إحالات ومكافآت CUT CLUB
      <ChevronDown className={`h-4 w-4 transition-transform ${open?'rotate-180':''}`} aria-hidden="true"/>
    </Button>
    {open&&<div className="space-y-2">
      <PosCutClubGems clientId={p.clientId}/>
      <PosReferralTree clientId={p.clientId}/>
      <PosOwnReferralCode clientId={p.clientId}/>
      {p.walletEnabled&&<PosReferralRewardWallet clientId={p.clientId} canApply={p.canApply&&!p.saving} onApply={p.onVoucher} onRemove={p.onClear} unified={p.unified}/>}
    </div>}
  </section>;
}
