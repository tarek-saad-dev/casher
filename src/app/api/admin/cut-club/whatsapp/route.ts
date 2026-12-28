// GET   /api/admin/cut-club/whatsapp  the CUT CLUB WhatsApp switches, their server flags, and what goes out now
// PATCH /api/admin/cut-club/whatsapp  { receiptCoins?: boolean, friendFirstVisit?: boolean, ... } turn messages on or off
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { readWhatsAppSwitches, saveWhatsAppSwitches } from '@/lib/cut-club/whatsappControls';
import { WHATSAPP_CONTROL_IDS, effectiveControls, flagOn, parseControlPatch, type WhatsAppControls } from '@/lib/cut-club/whatsappControlsModel';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

function view(switches: WhatsAppControls) {
  const flags = {} as WhatsAppControls;
  for (const id of WHATSAPP_CONTROL_IDS) flags[id] = flagOn(id);
  return { ok: true, switches, flags, effective: effectiveControls(switches) };
}

export async function GET() {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  try {
    return json(view(await readWhatsAppSwitches()));
  } catch (err) {
    console.error('[admin/cut-club/whatsapp GET]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نقرا مفاتيح رسايل الواتساب' }, 500);
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  let body: unknown;
  try { body = await req.json(); } catch { return json({ ok: false, error: 'بيانات غلط' }, 400); }
  const patch = parseControlPatch(body);
  if (!patch) return json({ ok: false, error: 'بيانات غلط' }, 400);
  try {
    const switches = await saveWhatsAppSwitches(patch);
    console.log(`[admin/cut-club/whatsapp] user=${auth.userId} set ${JSON.stringify(patch)}`);
    return json(view(switches));
  } catch (err) {
    console.error('[admin/cut-club/whatsapp PATCH]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نحفظ' }, 500);
  }
}
