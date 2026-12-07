'use client';

import { AlertTriangle, Loader2 } from 'lucide-react';
import {
  BORDER,
  GOLD,
  SURFACE,
  type AvailableSlot,
  type BookingMode,
  type BookingService,
  type BookingStep,
  formatDateLabel,
  slotDisplayLabel,
} from './types';

interface Props {
  step: BookingStep;
  mode: BookingMode;
  bookingDate: string;
  selectedBarberName: string;
  selectedServices: BookingService[];
  totalDuration: number;
  totalPrice: number;
  selectedSlot: AvailableSlot | null;
  customerName: string;
  selectedClientName?: string;
  stepHint: string | null;
  error: string | null;
  canProceed: boolean;
  isFinalStep: boolean;
  submitting: boolean;
  onPrimary: () => void;
  packageName?: string | null;
}

export function BookingWorkspaceSummary({
  packageName,
  step,
  mode,
  bookingDate,
  selectedBarberName,
  selectedServices,
  totalDuration,
  totalPrice,
  selectedSlot,
  customerName,
  selectedClientName,
  stepHint,
  error,
  canProceed,
  isFinalStep,
  submitting,
  onPrimary,
}: Props) {
  const customerDisplay = selectedClientName || customerName.trim();

  return (
    <aside
      className="hidden xl:flex flex-col w-72 xl:w-80 shrink-0 min-h-0 min-w-0 border-r p-4 gap-4 overflow-hidden"
      style={{ borderColor: BORDER, background: 'color-mix(in srgb, var(--surface) 60%, transparent)' }}
      aria-label="ملخص الحجز"
    >
      <div className="shrink-0">
        <p className="text-xs font-bold text-muted-foreground mb-2">الحالة الحالية</p>
        <p className="text-sm font-semibold text-foreground">
          الخطوة {step} من 3
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain space-y-4 pe-1">
      <div className="space-y-3 text-sm">
        <SummaryRow label="التاريخ" value={formatDateLabel(bookingDate)} />
        <SummaryRow
          label="الحلاق / الوضع"
          value={mode === 'nearest' ? 'أقرب حلاق متاح' : (selectedBarberName || '—')}
        />
        {packageName && <SummaryRow label="الباكدج" value={packageName} highlight />}
        <div>
          <p className="text-xs text-muted-foreground mb-1">الخدمات</p>
          {selectedServices.length === 0 ? (
            <p className="text-xs text-muted-foreground">لم تُختر بعد</p>
          ) : (
            <ul className="space-y-1">
              {selectedServices.map((s, i) => (
                <li key={s.ProID} className="text-xs text-foreground break-words">
                  {i + 1}. {s.ProName} — {s.DurationMinutes ?? 30} د
                </li>
              ))}
            </ul>
          )}
        </div>
        {selectedServices.length > 0 && (
          <>
            <SummaryRow label="المدة الإجمالية" value={`${totalDuration} دقيقة`} highlight />
            <SummaryRow label="السعر" value={`${totalPrice} ج.م`} highlight />
          </>
        )}
        <SummaryRow
          label="الموعد"
          value={selectedSlot ? slotDisplayLabel(selectedSlot) : '—'}
        />
        {selectedSlot && mode === 'nearest' && (
          <SummaryRow label="الحلاق" value={selectedSlot.barberName} />
        )}
        <SummaryRow label="العميل" value={customerDisplay || '—'} />
      </div>

      {(stepHint || error) && (
        <div
          className="flex gap-2 p-3 rounded-xl border text-xs"
          style={{
            borderColor: error ? 'color-mix(in srgb, var(--destructive) 35%, transparent)' : 'color-mix(in srgb, var(--warning) 35%, transparent)',
            background: error ? 'color-mix(in srgb, var(--destructive) 8%, transparent)' : 'color-mix(in srgb, var(--warning) 8%, transparent)',
          }}
        >
          <AlertTriangle size={14} className="shrink-0 mt-0.5" style={{ color: error ? 'var(--destructive)' : 'var(--warning)' }} />
          <p style={{ color: error ? 'var(--destructive)' : 'var(--warning)' }}>{error || stepHint}</p>
        </div>
      )}

      </div>

      <div className="shrink-0 border-t border-border pt-3">
        <button
          type="button"
          onClick={onPrimary}
          disabled={!canProceed || submitting}
          aria-busy={submitting}
          className="w-full min-h-[48px] rounded-xl bg-primary text-primary-foreground text-sm font-bold hover:bg-primary-hover disabled:opacity-40 flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {submitting ? (
            <><Loader2 size={16} className="animate-spin" aria-hidden="true" /> جاري الحجز...</>
          ) : isFinalStep ? (
            'تأكيد الحجز'
          ) : (
            step === 1 ? 'التالي: الموعد' : 'التالي: التأكيد'
          )}
        </button>
      </div>
    </aside>
  );
}

function SummaryRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex justify-between gap-2 items-start">
      <span className="text-xs text-muted-foreground shrink-0">{label}</span>
      <span className="min-w-0 break-words text-xs font-semibold text-start" style={{ color: highlight ? GOLD : 'var(--foreground)' }}>{value}</span>
    </div>
  );
}

/** Mobile/tablet sticky summary strip — info only; primary CTA lives in Footer (<xl). */
export function BookingWorkspaceSummaryMobile({
  totalDuration,
  totalPrice,
  selectedServicesCount,
  stepHint,
}: Pick<Props, 'totalDuration' | 'totalPrice' | 'stepHint'> & { selectedServicesCount: number }) {
  if (selectedServicesCount === 0 && !stepHint) return null;
  return (
    <div className="xl:hidden shrink-0 border-t px-4 py-2" style={{ borderColor: BORDER, background: SURFACE }}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
        <span className="font-bold" style={{ color: GOLD }}>{totalDuration} د · {totalPrice} ج.م</span>
        {stepHint && <span className="min-w-0 break-words text-warning">{stepHint}</span>}
      </div>
    </div>
  );
}
