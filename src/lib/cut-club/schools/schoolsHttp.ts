import 'server-only';
import { NextResponse } from 'next/server';
import { ClubAuthError, getCutClubSession } from '@/lib/cut-club/memberOtp';
import { SchoolError } from './schoolsService';

const headers = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };
export const reply = (value: unknown, status = 200) => NextResponse.json(value, { status, headers });

/** Words the cashier or the student sees for each refusal. */
export const SCHOOL_ERROR_AR: Record<string, string> = {
  SCHOOL_NOT_FOUND: 'المدرسة دي مش موجودة.',
  SCHOOL_DISABLED: 'المدرسة دي اتقفلت في CUT CLUB.',
  SCHOOL_NAME_INVALID: 'اكتب اسم المدرسة أو الجامعة كامل.',
  TOO_MANY_NEW_SCHOOLS: 'ضفت مدارس جديدة كتير الشهر ده. اختار من القايمة.',
  CHANGE_AT_CASHIER: 'كارنيهك متأكد على مدرسة تانية. غيّرها عند الكاشير بالكارنيه الجديد.',
  CARD_INVALID: 'اكتب رقم الكارنيه زي ما هو على الكارت.',
  CARD_USED: 'الكارنيه ده متأكد على حساب عميل تاني.',
  VERIFY_LIMIT: 'وصلت لأقصى عدد تأكيدات النهارده. خلي المدير يكمّل.',
  SCHOOL_REQUIRED: 'اختار مدرسة العميل الأول.',
  CLIENT_NOT_FOUND: 'العميل مش موجود.',
  USED_TODAY: 'العميل أخد خصم المدرسة النهارده خلاص.',
  NOT_VERIFIED: 'لازم الكاشير يشوف الكارنيه الأول.',
  CARD_EXPIRED: 'تأكيد الكارنيه خلص مع آخر السنة الدراسية. شوف الكارنيه الجديد.',
  NOT_OPEN: 'المدرسة لسه ما وصلتش للعدد اللي يفتح الخصم.',
  NO_ELIGIBLE_SERVICE: 'خصم المدرسة على الحلاقة أو الشعر والدقن بس.',
  SCHOOLS_DISABLED: 'المدارس والجامعات مش شغالة دلوقتي.',
  USE_CREW: 'الجامعات بقت جروبات: أسس جروب أو ادخل بكود صاحبك.',
  CREW_NAME_INVALID: 'اكتب اسم الجروب (من 2 لـ40 حرف) واسم الجامعة.',
  TOO_MANY_CREWS: 'أسست جروبين الشهر ده. ادخل جروب صاحبك بالكود.',
  CREW_CODE_INVALID: 'الكود 6 حروف وأرقام، زي ما هو في اللينك.',
  CREW_NOT_FOUND: 'مفيش جروب بالكود ده.',
  CREW_FULL: 'الجروب ده كامل. أسس جروب جديد لصحابك.',
  BAD_REQUEST: 'الطلب ناقص.',
};

export function schoolFailure(err: unknown, tag: string) {
  if (err instanceof SchoolError) return reply({ ok: false, code: err.code, error: SCHOOL_ERROR_AR[err.code] ?? 'مقدرناش نكمل.' }, err.status);
  if (err instanceof ClubAuthError) return reply({ ok: false, code: err.code }, err.status);
  const num = (err as { number?: number })?.number;
  if (num === 2601 || num === 2627) return reply({ ok: false, code: 'CONFLICT', error: 'حصل تعارض، جرّب تاني.' }, 409);
  console.error('[' + tag + ']', err instanceof Error ? err.message : err);
  return reply({ ok: false, code: 'SCHOOLS_UNAVAILABLE', error: 'المدارس مش متاحة دلوقتي.' }, 503);
}

/** Website: the member behind the opaque session; null when signed out or not linked to a profile. */
export async function memberFromSession(token: string | null): Promise<{ tenantId: string; clientId: number } | null> {
  const s = await getCutClubSession(token);
  if (!s || s.linkStatus !== 'ACTIVE' || !s.legacyClientId) return null;
  return { tenantId: s.tenantId, clientId: s.legacyClientId };
}

export function parseLines(raw: unknown): { lineId: string; proId: number; listPrice: number; qty: number }[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 30) return null;
  const out: { lineId: string; proId: number; listPrice: number; qty: number }[] = [];
  for (const [i, l] of raw.entries()) {
    const v = (l ?? {}) as Record<string, unknown>;
    const proId = Number(v.proId), listPrice = Number(v.listPrice), qty = Number(v.qty ?? 1);
    if (!Number.isSafeInteger(proId) || proId <= 0 || !Number.isFinite(listPrice) || listPrice < 0 || listPrice > 100000 || !Number.isSafeInteger(qty) || qty < 1 || qty > 50) return null;
    out.push({ lineId: typeof v.lineId === 'string' && v.lineId.length <= 80 ? v.lineId : String(i), proId, listPrice, qty });
  }
  return out;
}
