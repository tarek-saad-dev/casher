'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useSession } from '@/hooks/useSession';

type Report = { branchId: number; reviewCount: number; reviewAmount: number;
  uniqueCandidateCount: number; ambiguousCount: number; withoutCandidateCount: number };
const currency = new Intl.NumberFormat('ar-EG-u-nu-latn', { style: 'currency', currency: 'EGP' });

export default function DeductionOffsetReviewView() {
  const query = useSearchParams().toString();
  const { viewBranch, activeBranch } = useSession();
  const branch = viewBranch ?? activeBranch;
  return branch ? <BranchReview key={branch.branchId + ':' + query} branchId={branch.branchId}
    branchName={branch.branchName} query={query} /> : <p>اختار فرع عشان تعرض المراجعة.</p>;
}
export function BranchReview({ branchId, branchName, query }: { branchId: number; branchName: string; query: string }) {
  const initial = new URLSearchParams(query);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo', dateStyle: 'short' }).format(new Date());
  const [from, setFrom] = useState(initial.get('dateFrom') ?? initial.get('newDay') ?? today);
  const [to, setTo] = useState(initial.get('dateTo') ?? initial.get('newDay') ?? today);
  const [requestParams, setRequestParams] = useState(() => {
    initial.set('expectedBranchId', String(branchId));
    if (!(initial.has('newDay') && !initial.has('dateFrom') && !initial.has('dateTo'))) {
      initial.set('dateFrom', from);
      initial.set('dateTo', to);
    }
    return initial.toString();
  });
  const applied = new URLSearchParams(requestParams);
  const appliedDay = applied.get('newDay'), appliedShift = applied.get('shiftMoveId'), appliedUser = applied.get('userId');
  const [keepShift, setKeepShift] = useState(false);
  const [keepCashier, setKeepCashier] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/treasury/deduction-offset-review?' + requestParams, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        const data = await response.json();
        if (!response.ok || data.branchId !== branchId) throw new Error(data.error ?? 'الفرع اتغير.');
        if (!controller.signal.aborted) setReport(data);
      })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [branchId, requestParams]);

  return <main dir="rtl" className="mx-auto max-w-4xl space-y-4 p-4">
    <Link href="/treasury/daily" className="text-primary underline">الخزنة اليومية</Link>
    <h1 className="text-2xl font-bold">تسويات تحتاج مراجعة</h1>
    <p>{branchName} · حركات الوارد المسجلة باسم «معادلة». التقرير للمراجعة فقط، ومش بيغيّر الخزنة أو أرباح الشركة.</p>
    {appliedDay && <p>يوم العمل الحالي: <bdi>{appliedDay}</bdi>. عرض فترة بالتاريخ يلغي فلتر يوم العمل.</p>}
    {appliedShift && <p>فلتر الوردية الحالي: <bdi>#{appliedShift}</bdi>.</p>}
    {appliedUser && <p>فلتر الكاشير الحالي: <bdi>#{appliedUser}</bdi>.</p>}
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault();
      const next = new URLSearchParams(requestParams);
      next.delete('newDay');
      if (!keepShift) next.delete('shiftMoveId');
      if (!keepCashier) next.delete('userId');
      next.set('dateFrom', from);
      next.set('dateTo', to);
      if (next.toString() !== requestParams) { setError(''); setReport(null); setRequestParams(next.toString()); }
    }}>
      <label>من <input type="date" value={from} required onChange={event => setFrom(event.target.value)} /></label>
      <label>إلى <input type="date" value={to} required onChange={event => setTo(event.target.value)} /></label>
      {appliedShift && <label><input type="checkbox" checked={keepShift} onChange={event => setKeepShift(event.target.checked)} /> احتفظ بالوردية</label>}
      {appliedUser && <label><input type="checkbox" checked={keepCashier} onChange={event => setKeepCashier(event.target.checked)} /> احتفظ بالكاشير</label>}
      <button type="submit" className="rounded border px-3 py-2">عرض الفترة</button>
    </form>
    {error ? <p role="alert">{error}</p> : !report ? <p role="status">جاري التحميل…</p> : <>
      <p>إجمالي للمراجعة: <bdi>{currency.format(report.reviewAmount)}</bdi> في {report.reviewCount} حركة.</p>
      <ul className="list-inside list-disc">
        <li>مرشّح واحد مطابق في القيود الحالية: {report.uniqueCandidateCount}</li>
        <li>احتمال أكتر من مطابقة: {report.ambiguousCount}</li>
        <li>لا توجد مطابقة آمنة: {report.withoutCandidateCount}</li>
      </ul>
      <p>حتى لو ظهر مرشّح واحد، ده مش إثبات إن الحركتين اتسجلوا مع بعض.</p>
    </>}
  </main>;
}
