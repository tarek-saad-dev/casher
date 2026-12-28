'use client';

import { useId } from 'react';
import { Save, Loader2, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import DecemberReception, {type DecemberCheckoutControls,type DecemberGroupControls} from '@/components/pos/DecemberReception';
import PermanentReferralControls, {type PermanentReferralControlProps} from '@/components/pos/PermanentReferralControls';
import PosSchoolDiscount, {type PosSchoolControlProps} from '@/components/pos/PosSchoolDiscount';
import CartPanel from '@/components/pos/CartPanel';
import InvoiceSummary from '@/components/pos/InvoiceSummary';
import PaymentMethodSelect from '@/components/pos/PaymentMethodSelect';
import SplitPaymentInput from '@/components/pos/SplitPaymentInput';
import type { Barber, CartItem, PaymentMethod, SaleState, SaleTotals } from '@/lib/types';

export type StagingRewardVoucherControl = {value:string;disabled:boolean;onChange:(value:string)=>void;applied:boolean;busy:boolean;canPreview:boolean;error?:string;onPreview:()=>void};

interface PosInvoicePanelProps {
  state: SaleState;
  totals: SaleTotals;
  barbers: Barber[];
  paymentMethods: PaymentMethod[];
  splitPaymentActive: boolean;
  setSplitPaymentActive: (active: boolean) => void;
  saveError: string;
  saving: boolean;
  onRemove: (id: string) => void;
  onRemoveMany?: (ids: string[]) => void;
  onUpdateItem: (id: string, patch: Partial<CartItem>) => void;
  onDiscountPercentChange: (v: number) => void;
  onDiscountValueChange: (v: number) => void;
  onPaymentMethodSelect: (id: number) => void;
  onPaymentAllocationsChange: (allocations: SaleState['paymentAllocations']) => void;
  onSave: (forcePrint?: boolean, source?: string) => void;
  permanentReferral?: PermanentReferralControlProps;
  school?: PosSchoolControlProps;
  stagingRewardVoucher?: StagingRewardVoucherControl;
  decemberCheckout?: DecemberCheckoutControls;
  decemberSaleVersion?: number;
  decemberGroup?: DecemberGroupControls;
  showKeyboardHints?: boolean;
}

export default function PosInvoicePanel({
  state,
  totals,
  barbers,
  paymentMethods,
  splitPaymentActive,
  setSplitPaymentActive,
  saveError,
  saving: _saving,
  onRemove,
  onRemoveMany,
  onUpdateItem,
  onDiscountPercentChange,
  onDiscountValueChange,
  onPaymentMethodSelect,
  onPaymentAllocationsChange,
  onSave: _onSave,
  permanentReferral,
  school,
  stagingRewardVoucher,
  decemberCheckout,
  decemberSaleVersion,
  decemberGroup,
  showKeyboardHints = true,
}: PosInvoicePanelProps) {
  const voucherInputId=useId();
  const hasSplitAllocations = state.paymentAllocations.some(
    (pa) => pa.amount > 0 && pa.amount !== totals.grandTotal,
  );

  return (
    <div className="flex flex-col gap-3 lg:gap-4">
      {(process.env.NEXT_PUBLIC_DECEMBER_EXAM_POS_PREVIEW_ENABLED === 'true'||decemberCheckout) && <DecemberReception customer={state.customer} items={state.items} checkout={decemberCheckout} saving={_saving} saleVersion={decemberSaleVersion} groupControls={decemberGroup}/>}
      {permanentReferral && <PermanentReferralControls {...permanentReferral} clientId={state.customer?.ClientID??null} saving={_saving}/>}
      {school && <PosSchoolDiscount {...school} saving={_saving}/>}
      {stagingRewardVoucher&&state.customer&&(
        <div className="rounded-xl border border-dashed border-amber-500/50 bg-amber-500/5 p-3 space-y-2">
          <label htmlFor={voucherInputId} className="block text-sm font-semibold">كود قسيمة CUT CLUB للتجربة</label>
          <input id={voucherInputId} dir="ltr" autoComplete="off" spellCheck={false} type="text" maxLength={100}
            value={stagingRewardVoucher.value} disabled={_saving||stagingRewardVoucher.disabled||!!permanentReferral?.active||!!decemberCheckout?.active}
            onChange={e=>stagingRewardVoucher.onChange(e.target.value)}
            placeholder="CUT-…" className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-base"/>
          <p className="text-xs text-muted-foreground">Staging فقط — اختار العميل وخدمة واحدة بالسعر الأصلي ثم تحقق من القسيمة.</p>
          <div className="flex gap-2">
            <button type="button" className="min-h-10 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground disabled:opacity-50"
              disabled={_saving||stagingRewardVoucher.disabled||stagingRewardVoucher.busy||!stagingRewardVoucher.canPreview||stagingRewardVoucher.applied}
              onClick={stagingRewardVoucher.onPreview}>{stagingRewardVoucher.busy?'جاري التحقق…':stagingRewardVoucher.applied?'تم التحقق':'تحقق من القسيمة'}</button>
            {!!stagingRewardVoucher.value&&<button type="button" className="min-h-10 rounded-lg border px-3 text-sm" disabled={_saving} onClick={()=>stagingRewardVoucher.onChange('')}>إلغاء</button>}
          </div>
          {!!stagingRewardVoucher.value&&!stagingRewardVoucher.busy&&!stagingRewardVoucher.applied&&!stagingRewardVoucher.canPreview&&<p role="status" className="text-xs text-muted-foreground">اختار العميل وخدمة واحدة بدون خصم آخر، أو ألغِ القسيمة للمتابعة.</p>}
          {stagingRewardVoucher.error&&<p role="alert" className="text-sm text-destructive">{stagingRewardVoucher.error}</p>}
          {stagingRewardVoucher.applied&&<p role="status" className="text-sm font-semibold">الخدمة مستحقة — المطلوب صفر جنيه. يتم استهلاك القسيمة عند حفظ الفاتورة فقط.</p>}
        </div>
      )}
      <CartPanel
        items={state.items}
        barbers={barbers}
        onRemove={onRemove}
        onRemoveMany={onRemoveMany}
        onUpdateItem={onUpdateItem}
        editLocked={!!stagingRewardVoucher?.applied}
      />
      <Separator />
      <InvoiceSummary
        totals={totals}
        discountPercent={state.discountPercent}
        discountValue={state.discountValue}
        onDiscountPercentChange={onDiscountPercentChange}
        onDiscountValueChange={onDiscountValueChange}
        discountLocked={!!decemberCheckout?.active||!!permanentReferral?.active||!!stagingRewardVoucher?.value||!!school?.applied}
        discountLockKind={school?.applied?'school':stagingRewardVoucher?.value?'cutClub':permanentReferral?.active?'referral':'december'}
      />
      <Separator />
      {decemberCheckout?.active&&totals.grandTotal===0&&<p className="rounded-lg border p-3 text-sm font-bold">عرض ديسمبر — لا يوجد مبلغ للتحصيل</p>}
      {stagingRewardVoucher?.applied&&<p className="rounded-lg border p-3 text-sm font-bold">CUT CLUB — لا يوجد مبلغ للتحصيل</p>}
      {paymentMethods.length > 0 && !stagingRewardVoucher?.applied && !(decemberCheckout?.active&&totals.grandTotal===0) && (
        <>
          {!hasSplitAllocations ? (
            <PaymentMethodSelect
              methods={paymentMethods}
              selected={state.paymentMethodId}
              onSelect={onPaymentMethodSelect}
            />
          ) : null}

          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">دفع مختلط</span>
            <button
              type="button"
              onClick={() => {
                if (splitPaymentActive) {
                  const currentMethod = state.paymentMethodId || paymentMethods[0]?.ID;
                  const newAllocations = paymentMethods.map((m) => ({
                    paymentMethodId: m.ID,
                    amount: m.ID === currentMethod ? totals.grandTotal : 0,
                  }));
                  onPaymentAllocationsChange(newAllocations);
                  setSplitPaymentActive(false);
                } else {
                  const currentMethod = state.paymentMethodId || paymentMethods[0]?.ID;
                  const newAllocations = paymentMethods.map((m) => ({
                    paymentMethodId: m.ID,
                    amount: m.ID === currentMethod ? totals.grandTotal : 0,
                  }));
                  onPaymentAllocationsChange(newAllocations);
                  setSplitPaymentActive(true);
                }
              }}
              className={`min-h-11 rounded px-3 py-2 text-xs transition-colors ${
                splitPaymentActive
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
              }`}
            >
              {splitPaymentActive ? 'إلغاء' : 'تفعيل'}
            </button>
          </div>

          {splitPaymentActive && (
            <SplitPaymentInput
              methods={paymentMethods}
              grandTotal={totals.grandTotal}
              allocations={state.paymentAllocations}
              onChange={onPaymentAllocationsChange}
            />
          )}
        </>
      )}

      {saveError && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive-soft p-2.5 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {saveError}
        </div>
      )}

      {showKeyboardHints && (
        <div className="hidden space-y-1 text-xs text-muted-foreground md:block">
          <p>
            <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">F9</kbd> حفظ
            الفاتورة
          </p>
          <p>
            <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">+</kbd> حفظ
            (ضغطة) / حفظ وطباعة (ضغطتين)
          </p>
        </div>
      )}
    </div>
  );
}

interface PosInvoiceSaveActionsProps {
  saving: boolean;
  disabled: boolean;
  /** What is still missing before the invoice can be saved, in words for the cashier. */
  hint?: string | null;
  onSave: (forcePrint?: boolean, source?: string) => void;
}

export function PosInvoiceSaveActions({ saving, disabled, onSave, hint = null }: PosInvoiceSaveActionsProps) {
  return (
    <div className="space-y-1.5">
    {disabled && !saving && hint ? <p data-testid="pos-save-hint" className="text-center text-xs font-semibold text-muted-foreground">{hint}</p> : null}
    <div className="flex gap-2">
      <Button
        size="xl"
        className="flex-1 font-bold"
        type="button"
        onClick={() => onSave(false, 'save-button')}
        disabled={saving || disabled}
        aria-busy={saving || undefined}
      >
        {saving ? (
          <>
            <Loader2 className="size-5 animate-spin" aria-hidden />
            جاري الحفظ...
          </>
        ) : (
          <>
            <Save className="size-5" aria-hidden />
            حفظ (F9)
          </>
        )}
      </Button>
      <Button
        size="xl"
        className="px-5 font-bold"
        aria-label="حفظ سريع (+)"
        type="button"
        onClick={() => onSave(false, 'plus-button')}
        disabled={saving || disabled}
        variant="outline"
      >
        <span className="text-xl font-bold">+</span>
      </Button>
    </div>
    </div>
  );
}
