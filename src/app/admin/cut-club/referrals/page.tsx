'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const labels = {
  PENDING: 'قيد التأكيد',
  CONFIRMED: 'مؤكدة',
  REJECTED: 'مرفوضة',
  VOIDED: 'ملغاة',
};

type Ledger = {
  rows: {
    id: string;
    campaign: string;
    inviter: string;
    invitee: string;
    status: keyof typeof labels;
    invoiceId: number | null;
  }[];
  hasMore: boolean;
};

export default function ReferralsPage() {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState({ campaign: '', page: 1 });
  const [result, setResult] = useState<Ledger | 'error' | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(query.page) });
    if (query.campaign) params.set('campaign', query.campaign);
    async function load() {
      try {
        const response = await fetch('/api/admin/cut-club/referrals?' + params, { signal: controller.signal });
        if (!response.ok) throw new Error('LEDGER_UNAVAILABLE');
        const ledger = await response.json() as Ledger;
        if (!controller.signal.aborted) setResult(ledger);
      } catch {
        if (!controller.signal.aborted) setResult('error');
      }
    }
    void load();
    return () => controller.abort();
  }, [query]);

  function showPage(page: number, campaign = query.campaign) {
    setResult(null);
    setQuery({ campaign, page });
  }

  return (
    <div dir="rtl" className="space-y-5">
      <h1 className="text-2xl font-bold">إحالات عروض Cut Club</h1>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        showPage(1, input.trim().toUpperCase());
      }}>
        <label className="space-y-1">
          <span>كود العرض</span>
          <Input dir="ltr" value={input} onChange={event => setInput(event.target.value)}
            maxLength={48} pattern="[A-Za-z0-9_\\-]*" placeholder="كل العروض" />
        </label>
        <Button type="submit">عرض الإحالات</Button>
      </form>
      {result === null && <p role="status">جاري تحميل الإحالات…</p>}
      {result === 'error' && <div role="alert" className="flex items-center gap-3">
        <p>تعذر تحميل سجل الإحالات.</p>
        <Button variant="outline" onClick={() => showPage(query.page)}>إعادة المحاولة</Button>
      </div>}
      {result && result !== 'error' && (
        <>
          {result.rows.length === 0 ? <p>لا توجد إحالات في هذه الصفحة.</p> : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[38rem] text-right text-sm">
                <thead className="border-b">
                  <tr>{['العرض', 'صاحب الإحالة', 'العميل المدعو', 'الحالة', 'الفاتورة'].map(label =>
                    <th key={label} scope="col" className="p-3">{label}</th>)}</tr>
                </thead>
                <tbody>{result.rows.map(row => (
                  <tr key={row.campaign + ':' + row.id} className="border-b last:border-0">
                    <td className="p-3"><bdi>{row.campaign}</bdi></td>
                    <td className="p-3">{row.inviter}</td>
                    <td className="p-3">{row.invitee}</td>
                    <td className="p-3">{labels[row.status]}</td>
                    <td className="p-3">{row.invoiceId ?? '—'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {(query.page > 1 || result.hasMore) && (
            <nav aria-label="صفحات الإحالات" className="flex items-center gap-3">
              <Button variant="outline" disabled={query.page === 1} onClick={() => showPage(query.page - 1)}>السابق</Button>
              <span>{query.page}</span>
              <Button variant="outline" disabled={!result.hasMore || query.page >= 10000}
                onClick={() => showPage(query.page + 1)}>التالي</Button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
