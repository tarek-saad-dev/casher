'use client';
import TreasuryReceiptPartyButton from './TreasuryReceiptPartyButton';
import { isTreasuryInvoiceEvidenceRole } from '@/lib/treasury/incomeBreakdown';

import { useEffect, useState } from 'react';
import type { buildProvenance } from '@/lib/treasury/receiptProvenance';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useSession } from '@/hooks/useSession';
import { AUDIT_TREATMENT_LABELS, type ReceiptAuditRow } from '@/lib/treasury/retrospectiveReceiptAudit';
import { receiptProvenanceCsv, getSettlementHeaderReference } from '@/lib/treasury/receiptProvenanceCsv';
import { receiptAuditCsv } from '@/lib/treasury/retrospectiveReceiptAuditCsv';

type Report = Parameters<typeof receiptAuditCsv>[0] & {
  totalCents: number; count: number;
  totals: Record<ReceiptAuditRow['status'], { count: number; cents: number }>;
  capabilities: { hasLedger: boolean; hasSettlement: boolean };
};
const labels = { verified: 'موثّق بالمصدر', review: 'يحتاج مراجعة', unchanged: 'بلا تغيير مقترح' } as const;
const recorded = { invoice: 'تحصيل فاتورة', 'employee-mirror': 'قيد موظف', 'coded-category': 'تصنيف مسجل', unclassified: 'غير مصنف' } as const;
const evidence = { 'cash-peer': 'حركة الصادر المقابلة', 'ledger-credit': 'قيد دفتر الموظفين', settlement: 'معرف التسوية' } as const;
const format = new Intl.NumberFormat('ar-EG-u-nu-latn', { style: 'currency', currency: 'EGP' });
const money = (cents: number) => format.format(cents / 100);

export default function ReceiptAuditView() {
  const query = useSearchParams().toString();
  const { viewBranch, activeBranch, access } = useSession();
  const showTipDetail = Boolean(access && !access.isPartnerOnly && isTreasuryInvoiceEvidenceRole(access)
    && (access.isSuperAdmin || access.allowedPagePaths.includes('/admin/hr')));
  const branch = viewBranch ?? activeBranch;
  return branch ? <BranchReceiptAudit key={branch.branchId + ':' + query} branchId={branch.branchId}
    branchName={branch.branchName} query={query} showTipDetail={showTipDetail} /> : <p>اختار الفرع الأول.</p>;
}
export function BranchReceiptAudit({ branchId, branchName, query, showTipDetail = false }: {branchId: number; branchName: string; query: string; showTipDetail?: boolean}) {
  const initial = new URLSearchParams(query);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo', dateStyle: 'short' }).format(new Date());
  const start = today.slice(0, 7) + '-01';
  const [from, setFrom] = useState(initial.get('dateFrom') ?? initial.get('newDay') ?? start);
  const [to, setTo] = useState(initial.get('dateTo') ?? initial.get('newDay') ?? today);
  const [params, setParams] = useState(() => {
    initial.set('expectedBranchId', String(branchId));
    if (!(initial.has('newDay') && !initial.has('dateFrom') && !initial.has('dateTo'))) {
      initial.set('dateFrom', from); initial.set('dateTo', to);
    }
    return initial.toString();
  });
  const [result, setResult] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [traceSelection, setTraceSelection] = useState('');
  const [traceIds, setTraceIds] = useState<number[] | null>(null);
  const [trace, setTrace] = useState<ReturnType<typeof buildProvenance> | null>(null);
  const [traceError, setTraceError] = useState('');
  const [offset, setOffset] = useState(0);
  const applied = new URLSearchParams(params);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/treasury/receipt-audit?' + params, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        const data = await response.json();
        if (!response.ok || data.branchId !== branchId) throw new Error(data.error ?? 'الفرع اتغير.');
        if (!controller.signal.aborted) setResult(data);
      })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [branchId, params]);

  useEffect(() => {
    if (!traceIds) return;
    const controller = new AbortController();
    const next = new URLSearchParams(params);
    next.set('traceIds', traceIds.join(','));
    fetch('/api/treasury/receipt-audit?' + next, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        const data = await response.json();
        if (!response.ok || data.branchId !== branchId || !Array.isArray(data.provenance)) throw new Error('تعذر تتبع الحركات.');
        if (!controller.signal.aborted) setTrace(data.provenance);
      })
      .catch(() => { if (!controller.signal.aborted) setTraceError('تعذر تتبع الحركات.'); });
    return () => controller.abort();
  }, [traceIds, params, branchId]);

  function downloadTrace(items: ReturnType<typeof buildProvenance>) {
    const csv = receiptProvenanceCsv(items, branchId, applied);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'treasury-receipt-provenance.csv';
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function download(report: Report) {
    const url = URL.createObjectURL(new Blob([receiptAuditCsv(report)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'treasury-receipt-audit-' + branchId + '.csv';
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <main dir="rtl" className="mx-auto max-w-6xl space-y-4 p-4">
    <Link href="/treasury/daily" className="text-sm text-primary underline">الخزنة اليومية</Link>
    <h1 className="text-2xl font-bold">مراجعة إيصالات الخزنة</h1>
    <p>{branchName} · مقارنة التصنيف المسجل بالمقترح للقراءة فقط. مفيش تعديل على الإيرادات أو الخزنة.</p>
    {(applied.has('newDay') || applied.has('shiftMoveId') || applied.has('userId') || applied.has('paymentMethodKey') || applied.has('paymentMethodId')) &&
      <p>النطاق الحالي: {applied.get('newDay') ? 'يوم عمل ' + applied.get('newDay') + ' · ' : ''}
        {applied.get('shiftMoveId') ? 'وردية #' + applied.get('shiftMoveId') + ' · ' : ''}
        {applied.get('userId') ? 'فلتر كاشير مفعّل · ' : ''}
        {applied.get('paymentMethodKey') || applied.get('paymentMethodId') ? 'فلتر طريقة دفع مفعّل · ' : ''}
        عرض فترة جديدة يلغي الفلاتر دي.</p>}
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault();
      const next = new URLSearchParams({ dateFrom: from, dateTo: to, expectedBranchId: String(branchId) }).toString();
      if (next !== params) { setOffset(0); setResult(null); setError(''); setTraceSelection(''); setTraceIds(null); setTrace(null); setTraceError(''); setParams(next); }
    }}>
      <label>من <input type="date" required value={from} onChange={event => setFrom(event.target.value)} /></label>
      <label>إلى <input type="date" required value={to} onChange={event => setTo(event.target.value)} /></label>
      <button className="rounded border px-3 py-2" type="submit">عرض الفترة</button>
    </form>
    {error ? <p role="alert">{error}</p> : !result ? <p role="status">جاري تجهيز التقرير…</p> : <>
      <p>إجمالي الوارد المسجل والمقترح: <bdi>{money(result.totalCents)}</bdi> من {result.count} حركة. نفس الحركات ونفس المبالغ.</p>
      <ul className="list-inside list-disc">
        {(Object.keys(labels) as Array<keyof typeof labels>).map(key =>
          <li key={key}>{labels[key]}: <bdi>{money(result.totals[key].cents)}</bdi> ({result.totals[key].count})</li>)}
      </ul>
      <p className="text-sm text-muted-foreground">لقطة عند القراءة: <bdi>{result.snapshotTime}</bdi>. دي مش نسخة مؤرشفة من تقرير قديم.
        نسخة القاعدة <bdi>{result.policy}</bdi> · علم تصنيف الأرباح الحالي {result.classifiedProfitEnabled ? 'مفعّل' : 'غير مفعّل'}.
        {result.capabilities.hasLedger && result.capabilities.hasSettlement ? '' : ' بعض روابط دفتر الموظفين أو التسويات غير متاحة.'}
        الصادر المقابل مرجع فقط، وأي قيد دفتري من غير وارد خزنة خارج التقرير.</p>
      <button type="button" disabled={!result.count} className="rounded border px-3 py-2" onClick={() => download(result)}>تنزيل مراجعة الوارد (CSV)</button>
      {result.totals.review.count > 0 && result.totals.review.count <= 20 && (
        <button type="button" className="rounded border px-3 py-2" onClick={() => {
          setTrace(null); setTraceError(''); setTraceIds(result.rows.filter(row => row.status === 'review').map(row => row.id));
        }}>تتبّع كل حركات المراجعة ({result.totals.review.count})</button>
      )}
      {result.totals.review.count > 20 && <form onSubmit={event => {
        event.preventDefault();
        const tokens = traceSelection.trim().split(/[\s,،]+/u);
        const ids = tokens.map(Number);
        const inScope = new Set(result.rows.filter(row => row.status === 'review').map(row => row.id));
        if (tokens.some(token => !/^[1-9]\d{0,9}$/.test(token)) || ids.length > 20
          || new Set(ids).size !== ids.length || ids.some(id => !inScope.has(id))) {
          setTraceError('ادخل من 1 إلى 20 رقم حركة مختلفة من حركات المراجعة في النطاق الحالي.'); return;
        }
        setTrace(null); setTraceError(''); setTraceIds(ids);
      }}>
        <label>أرقام حركات المراجعة (حتى 20، مفصولة بفاصلة)
          <input className="m-2 rounded border p-2" value={traceSelection} onChange={event => setTraceSelection(event.target.value)} />
        </label><button type="submit" className="rounded border px-3 py-2">تتبّع الحركات المحددة</button>
      </form>}
      {traceError && <p role="alert">{traceError}</p>}
      {traceIds && !trace && !traceError && <p role="status">جاري تتبّع المصادر…</p>}
      {trace && <section className="space-y-2 rounded border p-3">
        <h2 className="font-bold">مراجع المصدر</h2>
        <p>وجود قيد مصدر مش بالضرورة إثبات لنوع الإيراد. مرشح المعادلة عمره ما يُعتبر رابط مثبت.</p>
        <ul>{trace.map(item => <li key={item.id}>#{item.id}: {item.available ? [
          item.canonicalCategory,
          item.registryId ? 'سجل مصدر #' + item.registryId + ' (' + item.registryKind + ')' : item.registryCount > 1 ? 'سجلات مصدر متعددة' : null,
          item.ledgerId ? 'قيد دفتر مطابق #' + item.ledgerId + ' (' + item.ledgerKind + ')' : item.ledgerCount > 1 ? 'أكثر من قيد مطابق' : null,
          getSettlementHeaderReference(item) ? 'مصدر التحويل مثبت: تسوية #' + getSettlementHeaderReference(item)
            + ' · التصنيف المالي ما زال للمراجعة' : null,
          item.payrollMirror ? 'قيد يومية مزدوج #' + item.payrollMirror.referenceId + ' · طرف الصادر #' + item.payrollMirror.outgoingId
            : item.payrollProbed === false ? 'فحص قيد اليومية غير متاح' : null,
          item.deductionCandidate ? 'عدد مرشحي المعادلة: ' + item.deductionCandidate.count
            + (item.deductionCandidate.reciprocalCandidateId ? ' · مرشّح غير مثبت #' + item.deductionCandidate.reciprocalCandidateId : '') : null,
        ].filter(Boolean).join(' · ') || 'لا يوجد دليل مصدر معروض' : 'غير متاحة في النطاق الحالي'}</li>)}</ul>
        <button type="button" className="rounded border px-3 py-2" onClick={() => downloadTrace(trace)}>تنزيل مراجع المصدر (CSV)</button>
      </section>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[40rem] text-right text-sm">
          <thead><tr>{['الحركة / التاريخ', 'التصنيف المسجل', 'المقترح', 'المبلغ', 'المرجع'].map(label => <th scope="col" className="p-2" key={label}>{label}</th>)}</tr></thead>
          <tbody>{result.rows.slice(offset, offset + 50).map(row => <tr className="border-t" key={row.id}>
            <td className="p-2">#{row.id} · {row.date}</td><td className="p-2">{recorded[row.recordedBucket]} {row.categoryId ? '#' + row.categoryId : ''}</td>
            <td className="p-2">{AUDIT_TREATMENT_LABELS[row.treatment]} · {labels[row.status]}</td>
            <td className="p-2"><bdi>{money(row.amountCents)}</bdi></td>
            <td className="p-2">{row.evidence ? evidence[row.evidence.kind] + ' #' + row.evidence.id : '—'}
              {showTipDetail && row.status === 'verified' && ((row.evidence?.kind === 'ledger-credit'
                  && (row.treatment === 'employee-tips' || row.treatment === 'employee-funding'))
                  || (row.evidence?.kind === 'settlement' && row.treatment === 'employee-cash-settlements')) && (
                <TreasuryReceiptPartyButton key={branchId + ':' + applied.toString() + ':' + row.id}
                  scope={applied.toString()} branchId={branchId} receiptId={row.id} methodId={row.methodId} />
              )}
            </td>
          </tr>)}</tbody>
        </table>
      </div>
      {result.count > 50 && <div className="flex justify-between">
        <button type="button" disabled={!offset} onClick={() => setOffset(offset - 50)}>السابق</button>
        <button type="button" disabled={offset + 50 >= result.count} onClick={() => setOffset(offset + 50)}>التالي</button>
      </div>}
    </>}
  </main>;
}
