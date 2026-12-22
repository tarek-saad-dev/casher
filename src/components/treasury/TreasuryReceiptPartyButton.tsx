'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import TreasuryProvenReceiptRows, { type ReceiptDetailsOutcome } from './TreasuryProvenReceiptRows';

export default function TreasuryReceiptPartyButton({ scope, branchId, receiptId, methodId, inheritColor = false, autoLoad = false, expectedAmountCents }: {
  scope: string; branchId: number; receiptId: number; methodId: number | null; inheritColor?: boolean; autoLoad?: boolean; expectedAmountCents?: number;
}) {
  const [result, setResult] = useState<ReceiptDetailsOutcome | null>(null);
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setPending(true);
    setResult(null);
    try {
      const prior = new URLSearchParams(scope);
      const q = new URLSearchParams();
      for (const key of ['dateFrom', 'dateTo', 'newDay', 'shiftMoveId', 'userId']) {
        const value = prior.get(key);
        if (value !== null) q.set(key, value);
      }
      q.set('expectedBranchId', String(branchId));
      q.set('receiptId', String(receiptId));
      q.set('paymentMethodKey', methodId == null ? 'unassigned' : String(methodId));
      const response = await fetch('/api/treasury/receipt-party?' + q.toString(), {
        signal: request.signal, cache: 'no-store', credentials: 'same-origin',
      });
      const output = response.ok ? await response.json() : null;
      if (!request.signal.aborted) setResult(output?.kind === 'proven' && output.branchId === branchId
        && output.receiptId === receiptId && (expectedAmountCents === undefined
          || (Array.isArray(output.rows) && output.rows.length === 1 && typeof output.rows[0]?.amount === 'number'
            && Math.round(output.rows[0].amount * 100) === expectedAmountCents)) ? output : { kind: response.status === 403 ? 'denied' : 'unproved' });
    } catch {
      if (!request.signal.aborted) setResult({ kind: 'unproved' });
    } finally {
      if (active.current === request) active.current = null;
      if (!request.signal.aborted) setPending(false);
    }
  }, [scope, branchId, receiptId, methodId, expectedAmountCents]);
  useEffect(() => {
    if (autoLoad) void load();
    return () => { active.current?.abort(); active.current = null; };
  }, [autoLoad, load]);
  if (result?.kind === 'denied') return <p className="text-xs text-muted-foreground">عرض الطرف مش متاح لصلاحياتك.</p>;
  return <div className={inheritColor ? 'mt-1 text-inherit' : 'mt-1 text-info'}>
    {autoLoad ? (pending && <p role="status">جاري التحقق من المستفيد…</p>) : (
      <button type="button" className="min-h-9 text-xs font-semibold underline" disabled={pending} onClick={load}>
        {pending ? 'جاري التحقق…' : 'عرض الطرف المثبت'}
      </button>
    )}
    {result && <TreasuryProvenReceiptRows authorized outcome={result} showAmount={!autoLoad} />}
  </div>;
}
