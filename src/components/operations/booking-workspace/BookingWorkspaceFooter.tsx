'use client';

import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { BORDER, type BookingStep } from './types';

interface Props {
  step: BookingStep;
  canGoBack: boolean;
  canProceed: boolean;
  isFinalStep: boolean;
  submitting: boolean;
  stepHint: string | null;
  onBack: () => void;
  onPrimary: () => void;
}

export function BookingWorkspaceFooter({
  step,
  canGoBack,
  canProceed,
  isFinalStep,
  submitting,
  stepHint,
  onBack,
  onPrimary,
}: Props) {
  return (
    <footer
      className="shrink-0 border-t px-3 py-3 sm:px-5 sm:py-4 flex items-center justify-between gap-2 sm:gap-3"
      style={{ borderColor: BORDER }}
    >
      <button
        type="button"
        onClick={onBack}
        disabled={!canGoBack || submitting}
        className="flex items-center gap-1 px-4 min-h-[48px] rounded-xl border text-sm font-semibold hover:bg-muted disabled:opacity-30 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        style={{ borderColor: BORDER }}
      >
        <ChevronRight size={16} />
        رجوع
      </button>

      <div className="flex-1 text-center hidden sm:block xl:hidden">
        {stepHint && !canProceed && (
          <p className="text-xs text-muted-foreground">{stepHint}</p>
        )}
      </div>

      <button
        type="button"
        onClick={onPrimary}
        disabled={!canProceed || submitting}
        aria-busy={submitting}
        className="flex xl:hidden items-center gap-2 px-3 sm:px-6 min-h-[48px] min-w-[112px] sm:min-w-[140px] rounded-xl bg-primary text-primary-foreground text-sm font-bold hover:bg-primary-hover disabled:opacity-40 transition-colors justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {submitting && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
        {submitting ? 'جاري الحجز...' : isFinalStep ? 'تأكيد الحجز' : step === 1 ? 'التالي: الموعد' : 'التالي: التأكيد'}
        {!isFinalStep && !submitting && <ChevronLeft size={16} />}
      </button>
    </footer>
  );
}
