/**
 * Phase C — Booking Workspace flow gates (presentation orchestration only).
 * Domain availability / create contracts live elsewhere and must stay untouched.
 */

export type OpsBookingFlowStep = 1 | 2 | 3;

export const OPS_BOOKING_FLOW_STEP_COUNT = 3 as const;

export const OPS_BOOKING_FLOW_LABELS = [
  'الخدمات',
  'الموعد',
  'العميل والتأكيد',
] as const;

/** Conflict / duration mismatch returns operator to Time (step 2), not a separate Review. */
export const OPS_BOOKING_CONFLICT_RECOVERY_STEP: OpsBookingFlowStep = 2;

export function opsBookingCanLeaveServices(args: {
  isDatePast: boolean;
  selectedServicesCount: number;
}): boolean {
  return !args.isDatePast && args.selectedServicesCount > 0;
}

export function opsBookingCanLeaveTime(args: {
  selectedSlot: { durationMinutes: number } | null;
  slotsAreCurrent: boolean;
  slotsViewState: 'idle' | 'loading' | 'ready' | 'empty' | 'error';
  totalDuration: number;
  mode: 'nearest' | 'specific';
  selectedBarberId: number | null;
}): boolean {
  if (args.mode === 'specific' && !args.selectedBarberId) return false;
  if (!args.selectedSlot) return false;
  if (!args.slotsAreCurrent) return false;
  if (args.slotsViewState !== 'ready') return false;
  return args.selectedSlot.durationMinutes === args.totalDuration;
}

export function opsBookingHasCustomer(args: {
  customerName: string;
  selectedClient: unknown | null;
}): boolean {
  return !!(args.customerName.trim() || args.selectedClient);
}

export function opsBookingCanSubmit(args: {
  canLeaveTime: boolean;
  hasCustomer: boolean;
}): boolean {
  return args.canLeaveTime && args.hasCustomer;
}

/**
 * «بدون بيانات» (owner request 2027-01-02): one press books with no name or phone.
 * The server creates a fresh phone-less client row (same as any staff booking with
 * a blank phone), so the POS can still open the invoice and no WhatsApp/CUT CLUB
 * message reaches anyone. The cashier can attach the real customer at the POS.
 */
export const OPS_BOOKING_NO_DATA_CUSTOMER_NAME = 'عميل بدون بيانات';

/** The quick button only needs a valid slot; customer fields are ignored. */
export function opsBookingCanSubmitWithoutData(args: {
  canLeaveTime: boolean;
}): boolean {
  return args.canLeaveTime;
}

/** Customer block sent to /api/public/booking/create. */
export function opsBookingCustomerPayload(args: {
  withoutData: boolean;
  selectedClient: { Name: string; Mobile?: string | null } | null;
  customerName: string;
  customerPhone: string;
}): { name: string; phone: string } {
  if (args.withoutData) {
    return { name: OPS_BOOKING_NO_DATA_CUSTOMER_NAME, phone: '' };
  }
  return {
    name: args.selectedClient?.Name || args.customerName,
    phone: args.customerPhone.trim() || args.selectedClient?.Mobile || '',
  };
}

/** Visible fields must match selected client for submit (create uses name/phone). */
export function hydrateCustomerFieldsFromClient(client: {
  Name: string;
  Mobile?: string | null;
}): { customerName: string; customerPhone: string } {
  return {
    customerName: client.Name,
    customerPhone: client.Mobile || '',
  };
}

/**
 * Dependency invalidation (matches useBookingWorkspace behavior — do not invent rules):
 * - services / duration → slot
 * - mode / employee / branch → slot (+ matrix when scope changes)
 * - date → slot
 * - customer → nothing for availability
 */
export type OpsBookingInvalidationTarget = 'slot' | 'none';

export function opsBookingInvalidationForChange(
  change:
    | 'services'
    | 'duration'
    | 'mode'
    | 'employee'
    | 'branch'
    | 'date'
    | 'customer',
): OpsBookingInvalidationTarget {
  if (change === 'customer') return 'none';
  return 'slot';
}
