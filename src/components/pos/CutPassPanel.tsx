'use client';

import { useEffect, useState } from 'react';
import { Ticket } from 'lucide-react';
import type { ChosenPassUnit } from '@/lib/cut-pass/posLines';
import { cutPassTheme } from '@/lib/cut-pass/cardTheme';

type Unit = { unitId: number; proId: number; name: string; isBonus: boolean };
type Pass = { clientPassId: number; nameAr: string; expiresAt: string; units: Unit[]; usedCount: number; totalCount: number };
type Req = { requestId: number; passProductId: number; nameAr: string; saleProId: number; price: number };
type State = { ok: boolean; enabled: boolean; saleProIds: number[]; passes: Pass[]; requests?: Req[]; forClient?: number };

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', timeZone: 'Africa/Cairo' });

/**
 * The customer's CUT PASS cards at the cashier: what's left on each card, one tap to use a visit
 * on its service line (the line turns 100% off), one tap to take it back. Shows nothing when
 * CUT PASS is off or the customer has no card.
 */
export default function CutPassPanel(props: {
  clientId: number;
  chosen: readonly ChosenPassUnit[];
  onUse: (unit: Unit & { passName: string }) => void;
  onUndo: (unitId: number) => void;
  /** A card the customer asked for in CUT CLUB: put its service on the invoice. */
  onAddCard?: (card: { saleProId: number; nameAr: string }) => void;
  /** Bumped after each saved invoice so the visits left reload. */
  refreshKey?: number;
}) {
  const { clientId, chosen, onUse, onUndo, onAddCard, refreshKey } = props;
  const [state, setState] = useState<State | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/pos/cut-pass?clientId=' + clientId, { cache: 'no-store', signal: controller.signal })
      .then((r) => r.json())
      .then((d: State) => { if (d && d.ok) setState({ ...d, forClient: clientId }); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [clientId, refreshKey]);

  // A reply for the previous customer is never shown for this one.
  const requests = state?.requests ?? [];
  if (!state?.enabled || state.forClient !== clientId || (state.passes.length === 0 && requests.length === 0)) return null;
  const chosenIds = new Set(chosen.map((c) => c.unitId));

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-primary/30 bg-primary/10 p-3" data-testid="cut-pass-panel">
      {requests.map((r) => (
        <div key={r.requestId} className="flex flex-wrap items-center justify-between gap-2 text-sm text-foreground" data-testid="cut-pass-request">
          <span className="flex items-center gap-1 font-bold"><Ticket className="h-4 w-4" aria-hidden style={{ color: cutPassTheme(r.nameAr).accent }} />طالب {r.nameAr} من CUT CLUB · {r.price} جنيه</span>
          {onAddCard && (
            <button type="button" onClick={() => onAddCard({ saleProId: r.saleProId, nameAr: r.nameAr })}
              className="min-h-11 rounded-md border border-primary/40 bg-background px-3 py-2 text-sm font-medium text-foreground hover:bg-primary/15">
              ضيف الكارت للفاتورة
            </button>
          )}
        </div>
      ))}
      {state.passes.map((p) => {
        const left = p.units.filter((u) => !u.isBonus && !chosenIds.has(u.unitId)).length;
        // One button per service kind: the first visit of that service not chosen yet.
        const kinds = new Map<string, Unit>();
        for (const u of p.units) {
          if (chosenIds.has(u.unitId)) continue;
          const k = u.proId + ':' + (u.isBonus ? 1 : 0);
          if (!kinds.has(k)) kinds.set(k, u);
        }
        const countOf = (u: Unit) => p.units.filter((x) => x.proId === u.proId && x.isBonus === u.isBonus && !chosenIds.has(x.unitId)).length;
        return (
          <div key={p.clientPassId} className="space-y-2 border-s-4 ps-2" style={{ borderColor: cutPassTheme(p.nameAr).accent }} data-theme={cutPassTheme(p.nameAr).key}>
            <div className="flex items-center justify-between gap-2 text-sm text-foreground">
              <span className="flex items-center gap-1 font-bold"><Ticket className="h-4 w-4" aria-hidden style={{ color: cutPassTheme(p.nameAr).accent }} />{p.nameAr}</span>
              <span className="text-xs text-muted-foreground">فاضل {left} من {p.totalCount} · لحد {fmtDate(p.expiresAt)}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {[...kinds.values()].map((u) => (
                <button key={u.unitId} type="button" onClick={() => onUse({ ...u, passName: p.nameAr })}
                  className="min-h-11 rounded-md border border-primary/40 bg-background px-3 py-2 text-sm font-medium text-foreground hover:bg-primary/15">
                  استخدم {u.name}{u.isBonus ? ' (هدية)' : ''} · {countOf(u)}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {chosen.length > 0 && (
        <div className="space-y-1 border-t border-primary/20 pt-2">
          {chosen.map((c) => (
            <div key={c.unitId} className="flex items-center justify-between gap-2 text-sm text-foreground">
              <span>{c.name} من الكارت</span>
              <button type="button" className="text-xs underline" onClick={() => onUndo(c.unitId)}>رجّعها</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
