'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2, Search, UserRound } from 'lucide-react';
import { Input } from '@/components/ui/input';

export type ReferrerMatch = { clientId: number; name: string; phoneLast4: string | null; code: string | null; canActivate: boolean };

/** Parses the referrer search answer; anything unexpected becomes an empty list. */
export function parseReferrerMatches(value: unknown): ReferrerMatch[] | null {
  if (!value || typeof value !== 'object' || (value as { ok?: unknown }).ok !== true) return null;
  const list = (value as { matches?: unknown }).matches;
  if (!Array.isArray(list)) return null;
  return list.flatMap((m): ReferrerMatch[] => {
    if (!m || typeof m !== 'object') return [];
    const r = m as Record<string, unknown>;
    if (!Number.isSafeInteger(r.clientId) || typeof r.name !== 'string') return [];
    const code = typeof r.code === 'string' && /^CUT-[0-9A-F]{24}$/.test(r.code) ? r.code : null;
    const phoneLast4 = typeof r.phoneLast4 === 'string' && /^[0-9]{4}$/.test(r.phoneLast4) ? r.phoneLast4 : null;
    return [{ clientId: r.clientId as number, name: r.name.slice(0, 80), phoneLast4, code, canActivate: !code && r.canActivate === true }];
  }).slice(0, 6);
}

/** Phone (8+ digits) or name (3+ letters), the same rule the server applies. */
export function referrerQueryReady(q: string): boolean {
  const t = q.trim();
  const digits = t.replace(/[^0-9٠-٩]/g, '');
  if (digits.length >= 8) return true;
  return !/[0-9٠-٩]/.test(t) && t.replace(/\s+/g, ' ').length >= 3;
}

/**
 * «مين اللي جابه؟»: the cashier types the friend's phone or name and taps them; no code typing.
 * Read only. Picking a friend hands their code to the normal referral check.
 */
export default function PosReferrerFinder({ clientId, disabled = false, onPick }: {
  /** The customer on the invoice, left out of the results. Null while registering a new customer. */
  clientId: number | null;
  disabled?: boolean;
  onPick: (code: string, name: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [matches, setMatches] = useState<ReferrerMatch[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [activating, setActivating] = useState<number | null>(null);
  const [activateError, setActivateError] = useState<string | null>(null);

  /** A friend with a paid visit but no code yet gets their code issued here, then picked. */
  async function choose(m: ReferrerMatch) {
    setActivateError(null);
    if (m.code) { onPick(m.code, m.name); setQuery(''); setMatches(null); return; }
    if (!m.canActivate) return;
    setActivating(m.clientId);
    try {
      const res = await fetch('/api/pos/referrals/referrer-activate', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: m.clientId }),
      });
      const data = await res.json().catch(() => null) as { ok?: unknown; code?: unknown; clientId?: unknown } | null;
      const code = res.ok && data?.ok === true && data.clientId === m.clientId && typeof data.code === 'string' && /^CUT-[0-9A-F]{24}$/.test(data.code) ? data.code : null;
      if (!code) { setActivateError(data?.code === 'PAID_VISIT_REQUIRED' ? 'صاحبه لسه معندوش زيارة مدفوعة، فمينفعش يبقى له كود.' : 'مقدرناش نطلّع كود صاحبه دلوقتي. جرّب تاني.'); return; }
      onPick(code, m.name); setQuery(''); setMatches(null);
    } catch { setActivateError('مقدرناش نطلّع كود صاحبه دلوقتي. جرّب تاني.'); }
    finally { setActivating(null); }
  }
  const seq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    const mine = ++seq.current;
    setFailed(false);
    if (!referrerQueryReady(q)) { setMatches(null); setLoading(false); return; }
    setLoading(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q });
        if (clientId !== null) params.set('clientId', String(clientId));
        const res = await fetch('/api/pos/referrals/referrer-search?' + params.toString(), { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        const parsed = parseReferrerMatches(await res.json().catch(() => null));
        if (mine !== seq.current) return;
        if (!res.ok || !parsed) { setFailed(true); setMatches(null); } else setMatches(parsed);
      } catch {
        if (mine === seq.current && !controller.signal.aborted) { setFailed(true); setMatches(null); }
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, clientId]);

  return (
    <div className="space-y-2" data-testid="pos-referrer-finder">
      <label className="block text-sm font-bold" htmlFor={`referrer-q-${clientId ?? 'new'}`}>مين صاحبه اللي جابه؟</label>
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          id={`referrer-q-${clientId ?? 'new'}`}
          data-testid="referrer-search-input"
          value={query}
          disabled={disabled}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="رقم موبايل صاحبه أو اسمه"
          autoComplete="off"
          className="h-12 bg-background ps-9 text-base"
          maxLength={60}
        />
        {loading && <Loader2 className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-label="بندوّر" />}
      </div>
      {activateError && <p role="alert" className="text-xs text-destructive" data-testid="referrer-activate-error">{activateError}</p>}
      {failed && <p role="alert" className="text-xs text-destructive">مقدرناش ندوّر دلوقتي. اكتب كود صاحبه تحت بدل كده.</p>}
      {matches && matches.length === 0 && !loading && <p className="text-xs text-muted-foreground" data-testid="referrer-no-match">مفيش عميل بالرقم أو الاسم ده. جرّب رقمه كامل.</p>}
      {matches && matches.length > 0 && (
        <ul className="space-y-1.5" data-testid="referrer-results">
          {matches.map((m) => (
            <li key={m.clientId}>
              <button
                type="button"
                data-testid="referrer-result"
                disabled={disabled || activating !== null || (!m.code && !m.canActivate)}
                onClick={() => void choose(m)}
                className="flex min-h-12 w-full items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-start transition-colors hover:border-success/60 hover:bg-success-soft disabled:cursor-not-allowed disabled:opacity-60"
              >
                <UserRound className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">{m.name}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {m.phoneLast4 ? <span dir="ltr">…{m.phoneLast4}</span> : null}
                    {activating === m.clientId ? ' · بنطلّع كوده…' : m.code ? ' · اضغط عشان تختاره' : m.canActivate ? ' · اضغط عشان تختاره، وكوده هيطلع دلوقتي' : ' · مينفعش: لسه معندوش زيارة مدفوعة'}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
