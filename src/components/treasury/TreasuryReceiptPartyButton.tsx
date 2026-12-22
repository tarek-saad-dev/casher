'use client';

import { useEffect, useRef, useState } from 'react';
import TreasuryProvenReceiptRows, { type ReceiptDetailsOutcome } from './TreasuryProvenReceiptRows';

export default function TreasuryReceiptPartyButton({ scope, branchId, receiptId, methodId, inheritColor = false }: {
  scope: string; branchId: number; receiptId: number; methodId: number | null; inheritColor?: boolean;
}) {
  const [result, setResult] = useState<ReceiptDetailsOutcome | null>(null);
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const load = async () => {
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
        && output.receiptId === receiptId ? output : { kind: response.status === 403 ? 'denied' : 'unproved' });
    } catch {
      if (!request.signal.aborted) setResult({ kind: 'unproved' });
    } finally {
      active.current = null;
      if (!request.signal.aborted) setPending(false);
    }
  };
  if (result?.kind === 'denied') return <p className="text-xs text-muted-foreground">عرض الطرف مش متاح لصلاحياتك.</p>;
  return <div className={inheritColor ? 'mt-1 text-inherit' : 'mt-1 text-info'}>
    <button type="button" className="min-h-9 text-xs font-semibold underline" disabled={pending} onClick={load}>
      {pending ? 'جاري التحقق…' : 'عرض الطرف المثبت'}
    </button>
    {result && <TreasuryProvenReceiptRows authorized outcome={result} />}
  </div>;
}
