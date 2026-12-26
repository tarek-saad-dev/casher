'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { INLINE_RECEIPT_PAGE_SIZE, type InlineReceiptGroup, type InlineReceiptRow } from '@/lib/treasury/inlineReceiptGroup';
import { AUDIT_TREATMENT_LABELS } from '@/lib/treasury/retrospectiveReceiptAudit';
import TreasuryReceiptPartyButton from './TreasuryReceiptPartyButton';

const currency = new Intl.NumberFormat('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function TreasuryInlineReceiptGroup({ group, scope, branchId, allowParty, reviewGroupId, excludeInternalPairs }: {
  group: InlineReceiptGroup; scope: string; branchId: number; allowParty: boolean; reviewGroupId?: string; excludeInternalPairs?: boolean;
}) {
  const region = useId();
  const panel = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<{ rows: InlineReceiptRow[]; offset: number; count: number; hasReviewSettlements?: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const load = async (offset: number) => {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setPending(true);
    setPage(null);
    setError(false);
    try {
      const q = new URLSearchParams(scope);
      q.set('expectedBranchId', String(branchId));
      q.set('inlineGroup', group);
      q.set('inlineOffset', String(offset));
      if (group === 'cash' && excludeInternalPairs) q.set('excludeInternalPairs', '1');
      const response = await fetch('/api/treasury/receipt-audit?' + q, {
        signal: request.signal, cache: 'no-store', credentials: 'same-origin',
      });
      const payload = response.ok ? await response.json() : null;
      if (request.signal.aborted) return;
      if (!payload || payload.branchId !== branchId || payload.group !== group || payload.offset !== offset
          || !Array.isArray(payload.rows) || payload.rows.length > INLINE_RECEIPT_PAGE_SIZE) {
        setError(true);
        return;
      }
      setPage(payload);
    } catch {
      if (!request.signal.aborted) setError(true);
    } finally {
      if (!request.signal.aborted) {
        setPending(false);
        active.current = null;
      }
    }
  };

  return <div className="mt-2 text-xs text-inherit">
    <button type="button" className="min-h-11 font-semibold underline" aria-expanded={open} aria-controls={region}
      onClick={() => {
        if (open) { active.current?.abort(); setPage(null); setPending(false); setOpen(false); }
        else { setOpen(true); void load(0); }
      }}>{group === 'settlement' ? (open ? 'إخفاء تفاصيل التسويات' : allowParty ? 'عرض المستفيدين من التسويات' : 'عرض تفاصيل التسويات')
        : open ? 'إخفاء تفاصيل الحركات' : 'عرض تفاصيل الحركات'}</button>
    {open && <section id={region} ref={panel} tabIndex={-1} aria-label="تفاصيل الحركات في البند" aria-busy={pending} className="border-s border-current/25 ps-2">
      {pending && <p role="status">جاري تحميل تفاصيل البند…</p>}
      {error && <p role="status">تعذر عرض تفاصيل البند في النطاق الحالي.</p>}
      {page && <>
        <p>الأرقام دي جزء من مجموع البند، مش مبالغ إضافية.</p>
        {group === 'cash' && page.hasReviewSettlements === true && reviewGroupId && (
          <a className="inline-block py-2 font-semibold underline" href={'#' + reviewGroupId}>
            تفاصيل التسويات المرتبطة بالمراجعة
          </a>
        )}
        {page.rows.length === 0 ? <p className="py-2">مفيش حركات مؤكدة معروضة في النطاق ده.</p> :
          <ul className="divide-y divide-current/15">
            {page.rows.map(row => <li key={row.id} className="py-2">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <p className="min-w-0 break-words">{AUDIT_TREATMENT_LABELS[row.treatment]} <bdi>#{row.id}</bdi> · <bdi>{row.date}</bdi></p>
                <bdi className="tabular-nums">{currency.format(row.amountCents / 100)}</bdi>
              </div>
              {row.recordedSettlementRef && <p>تسوية مرتبطة <bdi>#{row.recordedSettlementRef}</bdi> · التصنيف المالي يحتاج مراجعة</p>}
              {row.pairedReceiptId && <p>الحركة المقابلة <bdi>#{row.pairedReceiptId}</bdi></p>}
              {allowParty && row.canCheckParty && <TreasuryReceiptPartyButton scope={scope} branchId={branchId}
                receiptId={row.id} methodId={row.methodId} inheritColor autoLoad={group === 'settlement'} expectedAmountCents={group === 'settlement' ? row.amountCents : undefined} />}
            </li>)}
          </ul>}
        {(page.offset > 0 || page.offset + page.rows.length < page.count) &&
          <nav className="flex flex-wrap gap-3" aria-label="صفحات الحركات">
            <button type="button" disabled={page.offset === 0} className="min-h-11 underline disabled:no-underline"
              onClick={() => { panel.current?.focus(); void load(page.offset - INLINE_RECEIPT_PAGE_SIZE); }}>الحركات السابقة</button>
            <button type="button" disabled={page.offset + page.rows.length >= page.count} className="min-h-11 underline disabled:no-underline"
              onClick={() => { panel.current?.focus(); void load(page.offset + INLINE_RECEIPT_PAGE_SIZE); }}>الحركات التالية</button>
          </nav>}
      </>}
    </section>}
  </div>;
}
