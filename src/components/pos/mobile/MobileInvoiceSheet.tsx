'use client';

import type {PermanentReferralControlProps} from '@/components/pos/PermanentReferralControls';
import type {DecemberCheckoutControls,DecemberGroupControls} from '@/components/pos/DecemberReception';
import MobileBottomSheet from '@/components/pos/mobile/MobileBottomSheet';
import PosInvoicePanel, { PosInvoiceSaveActions, type StagingRewardVoucherControl } from '@/components/pos/PosInvoicePanel';
import type { Barber, CartItem, PaymentMethod, SaleState, SaleTotals } from '@/lib/types';

interface MobileInvoiceSheetProps {
  open: boolean;
  onClose: () => void;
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
  stagingRewardVoucher?: StagingRewardVoucherControl;
  decemberCheckout?: DecemberCheckoutControls;
  decemberSaleVersion?: number;
  decemberGroup?: DecemberGroupControls;
}

export default function MobileInvoiceSheet({
  open,
  onClose,
  ...panelProps
}: MobileInvoiceSheetProps) {
  return (
    <MobileBottomSheet
      open={open}
      onClose={onClose}
      title="الفاتورة"
      footer={
        <PosInvoiceSaveActions
          saving={panelProps.saving}
          disabled={panelProps.state.items.length === 0||!!panelProps.stagingRewardVoucher?.value&&(!panelProps.stagingRewardVoucher.applied||panelProps.stagingRewardVoucher.busy)}
          onSave={panelProps.onSave}
        />
      }
    >
      <PosInvoicePanel {...panelProps} showKeyboardHints={false} />
    </MobileBottomSheet>
  );
}
