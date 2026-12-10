'use client';

import { OpsFlowErrorBanner } from '../OpsFlowErrorBanner';
import { BookingStepCustomer } from './BookingStepCustomer';
import {
  type AvailableSlot,
  type BookingClient,
  type BookingMode,
  type BookingService,
  formatDateLabel,
  slotDisplayLabel,
} from './types';

interface Props {
  mode: BookingMode;
  bookingDate: string;
  selectedBarberName: string;
  selectedServices: BookingService[];
  totalDuration: number;
  totalPrice: number;
  selectedSlot: AvailableSlot | null;
  customerName: string;
  customerPhone: string;
  notes: string;
  clientSearch: string;
  clients: BookingClient[];
  selectedClient: BookingClient | null;
  showClients: boolean;
  selectedBranchCode?: string | null;
  error: string | null;
  onCustomerNameChange: (v: string) => void;
  onCustomerPhoneChange: (v: string) => void;
  onNotesChange: (v: string) => void;
  onClientSearchChange: (v: string) => void;
  onSelectClient: (c: BookingClient) => void;
  onClearClient: () => void;
  onShowClients: (v: boolean) => void;
  onEditServices: () => void;
  onEditTime: () => void;
  packageName?: string | null;
}

/**
 * Final step — customer entry + compact confirm summary (merged former steps 4+5).
 */
export function BookingStepConfirm({
  mode,
  bookingDate,
  selectedBarberName,
  selectedServices,
  totalDuration,
  totalPrice,
  selectedSlot,
  customerName,
  customerPhone,
  notes,
  clientSearch,
  clients,
  selectedClient,
  showClients,
  selectedBranchCode,
  error,
  onCustomerNameChange,
  onCustomerPhoneChange,
  onNotesChange,
  onClientSearchChange,
  onSelectClient,
  onClearClient,
  onShowClients,
  onEditServices,
  onEditTime,
  packageName,
}: Props) {
  const customerDisplay = selectedClient?.Name || customerName.trim();
  const barberDisplay =
    mode === 'nearest'
      ? `أقرب حلاق${selectedSlot?.barberName ? ` — ${selectedSlot.barberName}` : ''}`
      : selectedBarberName || '—';

  return (
    <div className="space-y-5 min-w-0">
      <div>
        <h3 className="text-base font-bold text-foreground">العميل والتأكيد</h3>
        <p className="text-xs text-muted-foreground mt-0.5">
          أكمل بيانات العميل ثم أكّد الحجز — يمكنك تعديل الخدمات أو الموعد دون إعادة البدء
        </p>
      </div>

      <section className="rounded-xl border border-border bg-card p-4 space-y-4" aria-label="ملخص الحجز">
        <h4 className="text-sm font-bold text-foreground">راجع تفاصيل الحجز</h4>
        <div className="min-w-0 space-y-1">
          <p className="text-xs text-muted-foreground">{packageName ? 'الباكدج' : 'الخدمات'}</p>
          <p className="text-sm font-semibold text-foreground break-words">
            {packageName || selectedServices.map((s) => s.ProName).join(' + ') || '—'}
          </p>
          {packageName && (
            <p className="text-xs text-muted-foreground break-words">
              {selectedServices.map((s) => s.ProName).join(' + ')}
            </p>
          )}
        </div>
        <dl className="grid grid-cols-1 gap-3 border-t border-border pt-3 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">التاريخ</dt>
            <dd className="mt-1 text-sm font-semibold text-foreground">{formatDateLabel(bookingDate)}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">الموعد</dt>
            <dd className="mt-1 text-sm font-semibold text-foreground">{selectedSlot ? slotDisplayLabel(selectedSlot) : '—'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">الحلاق</dt>
            <dd className="mt-1 text-sm font-semibold text-foreground break-words">{barberDisplay}</dd>
          </div>
          {selectedBranchCode && (
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">الفرع</dt>
              <dd className="mt-1 text-sm font-semibold text-foreground break-words">{selectedBranchCode}</dd>
            </div>
          )}
          {customerDisplay && (
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-xs text-muted-foreground">العميل</dt>
              <dd className="mt-1 text-sm font-semibold text-foreground break-words">{customerDisplay}</dd>
            </div>
          )}
        </dl>
        <dl className="grid grid-cols-2 gap-3 rounded-lg bg-surface-muted p-3">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">مدة الخدمة</dt>
            <dd className="mt-1 text-sm font-bold text-foreground tabular-nums">{totalDuration} دقيقة</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">إجمالي السعر</dt>
            <dd className="mt-1 text-sm font-bold text-primary tabular-nums break-words">{totalPrice} ج.م</dd>
          </div>
        </dl>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={onEditServices}
            className="min-h-11 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {packageName ? 'تغيير الباكدج' : 'تعديل الخدمات'}
          </button>
          <button
            type="button"
            onClick={onEditTime}
            className="min-h-11 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            تعديل الموعد
          </button>
        </div>
      </section>

      <BookingStepCustomer
        customerName={customerName}
        customerPhone={customerPhone}
        notes={notes}
        clientSearch={clientSearch}
        clients={clients}
        selectedClient={selectedClient}
        showClients={showClients}
        onCustomerNameChange={onCustomerNameChange}
        onCustomerPhoneChange={onCustomerPhoneChange}
        onNotesChange={onNotesChange}
        onClientSearchChange={onClientSearchChange}
        onSelectClient={onSelectClient}
        onClearClient={onClearClient}
        onShowClients={onShowClients}
      />

      {error && <OpsFlowErrorBanner message={error} />}

      <p className="text-xs text-muted-foreground">
        سيتم التحقق من توفر الموعد مرة أخرى عند التأكيد.
      </p>
    </div>
  );
}
