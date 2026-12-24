'use client';

import { useEffect, useState } from 'react';
import PermanentReferralDashboard from '@/components/cut-club/PermanentReferralDashboard';
import ReferralProgramBuilder from '@/components/cut-club/ReferralProgramBuilder';
import ReferralTreeAdmin from '@/components/cut-club/ReferralTreeAdmin';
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

function CampaignReferrals() {
  const [input, setInput] = useState('');
  const [status, setStatus] = useState('');
  const [invoice, setInvoice] = useState('');
  const [query, setQuery] = useState({ campaign: '', status: '', invoice: '', page: 1 });
  const [result, setResult] = useState<Ledger | 'error' | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(query.page) });
    if (query.campaign) params.set('campaign', query.campaign);
    if (query.status) params.set('status', query.status);
    if (query.invoice) params.set('invoiceId', query.invoice);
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

  function showPage(page: number, filters = query) {
    setResult(null);
    setQuery({ ...filters, page });
  }

  return (
    <div dir="rtl" className="space-y-5">
      <h1 className="text-2xl font-bold">إحالات عروض Cut Club</h1>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        showPage(1, { campaign: input.trim().toUpperCase(), status, invoice: invoice.trim(), page: 1 });
      }}>
        <label className="space-y-1">
          <span>كود العرض</span>
          <Input dir="ltr" value={input} onChange={event => setInput(event.target.value)}
            maxLength={48} pattern="[A-Za-z0-9_\\-]*" placeholder="كل العروض" />
        </label>
        <label className="space-y-1">
          <span>حالة الإحالة</span>
          <select className="block h-9 rounded-md border bg-background px-3 text-sm" value={status} onChange={event => setStatus(event.target.value)}>
            <option value="">كل الحالات</option>
            {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="space-y-1">
          <span>رقم الفاتورة</span>
          <Input dir="ltr" type="number" min={1} max={2147483647} step={1} value={invoice}
            onChange={event => setInvoice(event.target.value)} placeholder="كل الفواتير" />
        </label>
        <Button type="submit">عرض الإحالات</Button>
        <Button type="button" variant="outline" onClick={() => {
          setInput(''); setStatus(''); setInvoice('');
          showPage(1, { campaign: '', status: '', invoice: '', page: 1 });
        }}>مسح الفلاتر</Button>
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

export default function ReferralsPage(){
 const [view,setView]=useState<'campaign'|'permanent'|'builder'|'tree'>('campaign');
 return <div dir="rtl" className="space-y-5">
   <header className="space-y-2"><h1 className="text-2xl font-bold">مركز إدارة الإحالات</h1><p className="text-sm text-muted-foreground">تابع الإحالات الدائمة ومكافآت العملاء وإحالات الحملات من مكان واحد.</p></header>
   <div role="group" aria-label="نوع الإحالات" className="flex flex-wrap gap-2">
     <Button type="button" variant={view==='campaign'?'default':'outline'} aria-pressed={view==='campaign'} onClick={()=>setView('campaign')}>إحالات الحملات والعروض</Button>
     <Button type="button" variant={view==='permanent'?'default':'outline'} aria-pressed={view==='permanent'} onClick={()=>setView('permanent')}>الإحالات الدائمة والمكافآت</Button>
     <Button type="button" variant={view==='builder'?'default':'outline'} aria-pressed={view==='builder'} onClick={()=>setView('builder')}>تصميم البرامج والمسودات</Button>
     <Button type="button" variant={view==='tree'?'default':'outline'} aria-pressed={view==='tree'} onClick={()=>setView('tree')}>شجرة الإحالات</Button>
   </div>
   {view==='campaign'?<CampaignReferrals/>:view==='permanent'?<PermanentReferralDashboard/>:view==='tree'?<ReferralTreeAdmin/>:<ReferralProgramBuilder/>}
 </div>;
}
