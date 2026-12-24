'use client';
import type {UnifiedPosVoucher} from '@/lib/referrals/posUnifiedWallet';
import {useState} from 'react';
import type {DynamicReferralFinancialQuote} from '@/lib/referrals/dynamicPosPreviewContract';
import {Button} from '@/components/ui/button';
import PosReferralPreview from './PosReferralPreview';
import PosReferralRewardWallet from './PosReferralRewardWallet';
import PosOwnReferralCode from './PosOwnReferralCode';
import PosCutClubGems from './PosCutClubGems';
import PosReferralTree from './PosReferralTree';
export type PermanentReferralControlProps={
  active:boolean;stale:boolean;canApply:boolean;code:string|null;voucherId:number|null;walletEnabled:boolean;
  creditMinor?:number;unified?:{readOnly?:boolean;stagingPilot?:boolean;subtotalMinor:number;onVoucher:(voucher:UnifiedPosVoucher,clientId:number)=>void;onCredit:(minor:number,clientId:number)=>void};
  percent?:number;dynamic?:{readOnly?:boolean;stagingPilot?:boolean;key:string;items:{proId:number;sPrice:number;qty:number;bonus:number}[];onApply:(code:string,clientId:number,quote:DynamicReferralFinancialQuote)=>void};
  onCode:(code:string,clientId:number)=>void;onVoucher:(voucherId:number,clientId:number)=>void;onClear:()=>void;
};
export default function PermanentReferralControls(p:PermanentReferralControlProps&{clientId:number|null;saving:boolean}){
  const [open,setOpen]=useState(false);
  if(p.active)return <section className="rounded-lg border p-3 space-y-2" dir="rtl" aria-label="خصم الإحالة المطبق">
    <p className="font-semibold text-sm">{p.stale?'الفاتورة اتغيرت — أعد فحص الإحالة':p.creditMinor?'رصيد الإحالة '+(p.creditMinor/100)+' ج.م مطبّق':p.code?'خصم الإحالة '+(p.percent??50)+'% مطبّق':'مكافأة الإحالة '+(p.percent??20)+'% مطبّقة'}</p>
    <p className="text-xs text-muted-foreground">الخصم على المسودة؛ التأكيد النهائي عند حفظ الفاتورة.</p>
    <Button type="button" variant="outline" className="w-full" disabled={p.saving} onClick={p.onClear}>إلغاء خصم الإحالة</Button>
  </section>;
  if(!p.clientId)return null;
  return <section dir="rtl" className="space-y-2">
    <Button type="button" variant="outline" className="w-full" disabled={p.saving} onClick={()=>setOpen(v=>!v)} aria-expanded={open}>إحالات ومكافآت CUT CLUB</Button>
    {open&&<div className="space-y-2" key={p.dynamic?.key??p.clientId}>
      <PosCutClubGems clientId={p.clientId}/>
      <PosReferralTree clientId={p.clientId}/>
      <PosOwnReferralCode clientId={p.clientId}/>
      <PosReferralPreview clientId={p.clientId} canApply={p.canApply&&!p.saving} onApply={p.dynamic?undefined:p.onCode} dynamic={p.dynamic}/>
      {p.walletEnabled&&<PosReferralRewardWallet clientId={p.clientId} canApply={p.canApply&&!p.saving} onApply={p.onVoucher} onRemove={p.onClear} unified={p.unified}/>}
    </div>}
  </section>;
}
