// Legacy global clear is deliberately unavailable. No tenant-scoped,
// recoverable bulk deletion contract exists for the financial ledger.
import { NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';

export const runtime = 'nodejs';

export async function POST() {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  return NextResponse.json({
    ok: false,
    code: 'STORE_CLEAR_DISABLED',
    error: 'مسح بيانات المتجر بالكامل غير متاح حفاظًا على سجلات العملاء والمعاملات.',
  }, { status: 409 });
}
