/**
 * Name resolution for the booking tools.
 *
 * A person says «احجز لزياد الساعة ٩» or «بروتين شعر طويل», not EmpID 12 and ProID 16. Without
 * this, every such booking cost two extra calls — cashier_employees and cashier_services — just to
 * turn two names into two ids, and the caller had to do the matching itself. The bridge now does it
 * the same way it already resolves a client: through the app's own routes, over the same minted
 * session, so the tenant and branch gates are the ones a browser call would hit.
 *
 * Matching is exact after normalisation, never fuzzy: a wrong barber or a wrong service on a real
 * booking is worse than an error that asks for the id. Two matches is an error, not a coin toss.
 */
import 'server-only';
import type { AgentToolPrepareContext } from '../types';

/** Fold the differences that make the same Arabic name look different: alef forms, taa marbuta,
 *  diacritics, tatweel, case and runs of whitespace. */
export function normalizeName(value: string): string {
  return String(value ?? '')
    .replace(/[\u0640\u064B-\u0652]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

type EmployeeRow = { EmpID?: number; EmpName?: string };
type ServiceRow = {
  ProID?: number;
  ProName?: string;
  ProNameAr?: string | null;
  SPrice?: number;
  SPrice1?: number | null;
  DurationMinutes?: number | null;
};

async function loadEmployees(ctx: AgentToolPrepareContext): Promise<EmployeeRow[]> {
  const res = await ctx.call({ path: '/api/employees', method: 'GET' });
  if (res.status !== 200) throw new Error('تعذر قراءة قائمة الحلاقين');
  const data = res.data as unknown;
  if (Array.isArray(data)) return data as EmployeeRow[];
  const wrapped = (data ?? {}) as { employees?: EmployeeRow[] };
  return Array.isArray(wrapped.employees) ? wrapped.employees : [];
}

async function loadServiceCatalog(ctx: AgentToolPrepareContext): Promise<ServiceRow[]> {
  const res = await ctx.call({ path: '/api/services', method: 'GET' });
  if (res.status !== 200) throw new Error('تعذر قراءة قائمة الخدمات');
  const data = (res.data ?? {}) as { services?: ServiceRow[] };
  return Array.isArray(data.services) ? data.services : [];
}

/** The service ids a booking call carries: `serviceIds` when present, else the single `proId`. */
export function bookingServiceIds(values: Readonly<Record<string, string>>): number[] {
  const raw = (values.serviceIds ?? '').trim();
  if (raw !== '') {
    return raw
      .split(',')
      .map((part) => Number(part.trim()))
      .filter((id) => Number.isSafeInteger(id) && id > 0);
  }
  const single = Number(values.proId ?? '');
  return Number.isSafeInteger(single) && single > 0 ? [single] : [];
}

/** `empId` when given, otherwise the one active barber whose name matches exactly. */
export async function resolveEmployeeForBooking(
  values: Readonly<Record<string, string>>,
  ctx: AgentToolPrepareContext,
): Promise<Readonly<Record<string, string>>> {
  if (values.empId !== undefined && String(values.empId).trim() !== '') return values;

  const name = (values.empName ?? '').trim();
  if (name === '') throw new Error('Provide empId, or empName so the barber can be found');

  const wanted = normalizeName(name);
  const matches = (await loadEmployees(ctx)).filter(
    (row) => normalizeName(String(row.EmpName ?? '')) === wanted,
  );
  if (matches.length === 1) return { ...values, empId: String(matches[0].EmpID) };
  if (matches.length > 1) {
    throw new Error(`أكثر من حلاق بالاسم "${name}"، أرسل empId`);
  }
  throw new Error(`لا يوجد حلاق بالاسم "${name}"`);
}

/** `serviceIds`/`proId` when given, otherwise the catalog ids for `serviceNames`. */
export async function resolveServicesForBooking(
  values: Readonly<Record<string, string>>,
  ctx: AgentToolPrepareContext,
): Promise<Readonly<Record<string, string>>> {
  if (bookingServiceIds(values).length > 0) return values;

  const raw = (values.serviceNames ?? '').trim();
  if (raw === '') return values;

  const catalog = await loadServiceCatalog(ctx);
  const ids = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((name) => {
      const wanted = normalizeName(name);
      const matches = catalog.filter(
        (row) =>
          normalizeName(String(row.ProName ?? '')) === wanted ||
          normalizeName(String(row.ProNameAr ?? '')) === wanted,
      );
      if (matches.length === 1) return Number(matches[0].ProID);
      if (matches.length > 1) throw new Error(`أكثر من خدمة بالاسم "${name}"، أرسل serviceIds`);
      throw new Error(`لا توجد خدمة بالاسم "${name}"`);
    });

  if (ids.length === 0) return values;
  return { ...values, serviceIds: ids.join(',') };
}
