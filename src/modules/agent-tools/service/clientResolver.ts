/**
 * Client resolution for the booking tool.
 *
 * A person says "book him under 0122…" or "book for Ahmed", not a ClientID. The bridge resolves
 * that to a real client row before the booking route runs: it searches the tenant's customers by
 * phone, uses the first exact phone match, and only creates a client when a name was given as well.
 * Everything here goes through the app's own routes over the same minted session, so the tenant and
 * branch gates are the ones a browser call would hit.
 */
import 'server-only';
import type { AgentToolPrepareContext } from '../types';

/** Digits only, with the Egyptian country code folded back to the local leading zero. */
export function normalizePhone(value: string): string {
  const digits = value.replace(/\D+/g, '');
  if (digits.startsWith('0020') && digits.length >= 14) return '0' + digits.slice(4);
  if (digits.startsWith('20') && digits.length >= 12) return '0' + digits.slice(2);
  if (digits.length === 10 && digits.startsWith('1')) return '0' + digits;
  return digits;
}

export async function resolveClientForBooking(
  values: Readonly<Record<string, string>>,
  ctx: AgentToolPrepareContext,
): Promise<Readonly<Record<string, string>>> {
  if (values.clientId !== undefined && values.clientId !== '') return values;

  const phone = (values.clientPhone ?? '').trim();
  const name = (values.clientName ?? '').trim();
  if (phone === '') {
    throw new Error('Provide clientId, or clientPhone so the client can be found or created');
  }

  const searched = await ctx.call({
    path: '/api/customers',
    method: 'GET',
    query: { q: phone },
  });
  const rows = Array.isArray(searched.data) ? (searched.data as Array<Record<string, unknown>>) : [];
  const wanted = normalizePhone(phone);
  const exact = rows.find((row) => normalizePhone(String(row.Mobile ?? '')) === wanted);
  const chosen = exact ?? (rows.length === 1 ? rows[0] : undefined);
  if (chosen && chosen.ClientID != null) {
    return { ...values, clientId: String(chosen.ClientID) };
  }

  if (name === '') {
    throw new Error(
      'No client with that phone number. Send clientName too so the client can be created.',
    );
  }

  const created = await ctx.call({
    path: '/api/customers',
    method: 'POST',
    body: { name, mobile: phone },
  });
  const body = (created.data ?? {}) as Record<string, unknown>;
  const id =
    body.ClientID ??
    body.clientId ??
    (typeof body.client === 'object' && body.client !== null
      ? (body.client as Record<string, unknown>).ClientID
      : undefined);
  if (created.status >= 300 || id == null) {
    throw new Error('Could not create the client for that phone number');
  }
  return { ...values, clientId: String(id) };
}
