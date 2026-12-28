/**
 * CUT CLUB WhatsApp controls (owner ask 2026-12-27: "ظبط التحكم فيها من cashier system ب ux سهل ومباشر").
 * One switch per message, kept in dbo.TblSettingValues (Name, Value 1/0), set from /admin/cut-club/whatsapp.
 * The server flags stay as the emergency stop: a message goes only while its server flag is on AND its switch is on.
 * A switch nobody has touched yet counts as on.
 */
export const WHATSAPP_CONTROL_KEYS = {
  receiptCoins: 'CutClubWa.ReceiptCoins',
  friendFirstVisit: 'CutClubWa.FriendFirstVisit',
  friendCameBack: 'CutClubWa.FriendCameBack',
  milestone: 'CutClubWa.Milestone',
  tierUp: 'CutClubWa.TierUp',
} as const;

export type WhatsAppControlId = keyof typeof WHATSAPP_CONTROL_KEYS;
export type WhatsAppControls = Record<WhatsAppControlId, boolean>;
export const WHATSAPP_CONTROL_IDS = Object.keys(WHATSAPP_CONTROL_KEYS) as WhatsAppControlId[];

/** Which server flag each message also needs. */
export const WHATSAPP_CONTROL_FLAG: Record<WhatsAppControlId, 'CUT_CLUB_RECEIPT_COINS_ENABLED' | 'CUT_CLUB_MOMENTS_WHATSAPP_ENABLED'> = {
  receiptCoins: 'CUT_CLUB_RECEIPT_COINS_ENABLED',
  friendFirstVisit: 'CUT_CLUB_MOMENTS_WHATSAPP_ENABLED',
  friendCameBack: 'CUT_CLUB_MOMENTS_WHATSAPP_ENABLED',
  milestone: 'CUT_CLUB_MOMENTS_WHATSAPP_ENABLED',
  tierUp: 'CUT_CLUB_MOMENTS_WHATSAPP_ENABLED',
};

/** Switch values from stored rows: a missing row is on, 0 is off. */
export function switchesFromRows(rows: Array<{ Name: string; Value: number | string | null }>): WhatsAppControls {
  const byName = new Map(rows.map((r) => [String(r.Name), Number(r.Value)]));
  const out = {} as WhatsAppControls;
  for (const id of WHATSAPP_CONTROL_IDS) {
    const v = byName.get(WHATSAPP_CONTROL_KEYS[id]);
    out[id] = v === undefined || !Number.isFinite(v) ? true : v !== 0;
  }
  return out;
}

export function flagOn(id: WhatsAppControlId, env: Record<string, string | undefined> = process.env): boolean {
  return env[WHATSAPP_CONTROL_FLAG[id]] === 'true';
}

/** What actually goes out: the server flag and the switch both on. */
export function effectiveControls(switches: WhatsAppControls, env: Record<string, string | undefined> = process.env): WhatsAppControls {
  const out = {} as WhatsAppControls;
  for (const id of WHATSAPP_CONTROL_IDS) out[id] = flagOn(id, env) && switches[id];
  return out;
}

/** Only known ids with true/false; anything else is refused. */
export function parseControlPatch(body: unknown): Partial<WhatsAppControls> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const out: Partial<WhatsAppControls> = {};
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (!(WHATSAPP_CONTROL_IDS as string[]).includes(k) || typeof v !== 'boolean') return null;
    out[k as WhatsAppControlId] = v;
  }
  return Object.keys(out).length ? out : null;
}
