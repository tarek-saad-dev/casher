/**
 * The operational writes the in-POS assistant may run.
 *
 * The assistant is offered a short, named list rather than the whole write surface. It is what a
 * cashier does at the counter: bookings, the queue, invoices, expenses, tips, the treasury, income,
 * the day and the shift, attendance, and the client record. Catalog and settings writes (services,
 * packages, store items), payroll closes, WhatsApp sends, users and partners stay out — those are
 * admin work, and they stay in the owner's own bot, not in the panel.
 *
 * The list is by name and resolved against the catalogs, so a tool definition lives in exactly one
 * place: this module never copies a route path or an input schema.
 *
 * Nothing here decides authorization. Every name below is a normal catalog tool whose own checks and
 * whose wrapped route run exactly as they do for the screen, as the signed-in user.
 */
import 'server-only';
import { findAnyAgentTool } from '../catalogs';
import type { AgentToolDefinition } from '../types';

export const CASHIER_PANEL_WRITE_TOOL_NAMES = [
  // Bookings
  'booking_create',
  'booking_confirm',
  'booking_cancel',
  'booking_reschedule',
  'booking_arrive',
  'booking_convert',
  // Queue
  'queue_create',
  'queue_quick_add',
  'queue_cancel',
  'queue_announce',
  // Money at the counter
  'sale_create',
  'expense_create',
  'income_create',
  'tip_create',
  'treasury_transfer',
  // Day, shift, attendance
  'day_open',
  'day_close',
  'shift_open',
  'shift_close',
  'attendance_save',
  // Client
  'customer_create',
  'customer_update',
  'loyalty_adjust',
] as const;

/**
 * Actions that cannot be undone, or that close a money period. The turn does not run one of these
 * when the model proposes it: it comes back as a pending action, the cashier sees what would happen,
 * and only a second request carrying the signed token runs it.
 */
export const CASHIER_PANEL_CONFIRM_TOOL_NAMES = [
  'booking_cancel',
  'queue_cancel',
  'day_close',
  'shift_close',
  'treasury_transfer',
] as const;

const PANEL_WRITE_NAMES: ReadonlySet<string> = new Set(CASHIER_PANEL_WRITE_TOOL_NAMES);
const CONFIRM_NAMES: ReadonlySet<string> = new Set(CASHIER_PANEL_CONFIRM_TOOL_NAMES);

/** Resolved once: a name that is not in a catalog is a bug here, not a quiet gap in the panel. */
const PANEL_WRITE_TOOLS: readonly AgentToolDefinition[] = CASHIER_PANEL_WRITE_TOOL_NAMES.map((name) => {
  const definition = findAnyAgentTool(name);
  if (!definition) throw new Error(`cashier panel writes: no catalog tool named "${name}"`);
  if (definition.risk !== 'write') {
    throw new Error(`cashier panel writes: "${name}" is not a write tool`);
  }
  return definition;
});

export function cashierPanelWriteTools(): readonly AgentToolDefinition[] {
  return PANEL_WRITE_TOOLS;
}

export function isPanelWriteTool(name: string): boolean {
  return PANEL_WRITE_NAMES.has(name);
}

export function requiresPanelConfirmation(name: string): boolean {
  return CONFIRM_NAMES.has(name);
}

type Values = Readonly<Record<string, unknown>>;

function text(values: Values, key: string): string | null {
  const raw = values[key];
  if (raw === undefined || raw === null) return null;
  const value = String(raw).trim();
  return value === '' ? null : value;
}

/**
 * What the cashier is about to do, in their words, for the confirmation card. Built from the tool
 * and the arguments the model proposed, so it says what will actually run — not what the model
 * narrated around it.
 */
export function describePendingWrite(name: string, values: Values): string {
  const id = text(values, 'id');
  switch (name) {
    case 'booking_cancel': {
      const reason = text(values, 'cancelReason');
      return `إلغاء حجز رقم ${id ?? '؟'}${reason ? ` — ${reason}` : ''}`;
    }
    case 'queue_cancel': {
      const notes = text(values, 'notes');
      return `إلغاء تذكرة طابور رقم ${id ?? '؟'}${notes ? ` — ${notes}` : ''}`;
    }
    case 'day_close': {
      return text(values, 'forceCloseShifts') === 'true'
        ? 'قفل يوم العمل، مع قفل أي شيفت لسه مفتوح'
        : 'قفل يوم العمل';
    }
    case 'shift_close':
      return `قفل الشيفت رقم ${text(values, 'shiftMoveID') ?? '؟'}`;
    case 'treasury_transfer': {
      const amount = text(values, 'amount') ?? '؟';
      const from = text(values, 'fromPaymentMethodId') ?? '؟';
      const to = text(values, 'toPaymentMethodId') ?? '؟';
      return `تحويل ${amount} جنيه من طريقة دفع ${from} إلى ${to}`;
    }
    default: {
      const tool = findAnyAgentTool(name);
      return tool ? tool.title : name;
    }
  }
}

/**
 * The answer after a confirmed action ran. The model is not in this path: the words come from the
 * tool result, so a confirmed cancel reports what the route actually did.
 */
export function describeConfirmedWrite(
  name: string,
  values: Values,
  outcome: { readonly ok: boolean; readonly data: unknown; readonly message?: string | null },
): string {
  const what = describePendingWrite(name, values);
  if (!outcome.ok) {
    return `ما تمش تنفيذ «${what}». ${outcome.message ?? 'الطلب اترفض.'}`;
  }
  const id = extractId(outcome.data);
  return `تم: ${what}.${id ? ` رقم ${id}.` : ''}`;
}

function extractId(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const record = data as Record<string, unknown>;
  for (const key of ['id', 'bookingId', 'BookingID', 'invoiceId', 'saleId', 'queueId', 'dayID', 'shiftMoveID', 'auditId']) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}
