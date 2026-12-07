'use client';

import { useEffect, useMemo, useState } from 'react';
import { Package, RefreshCw, Search } from 'lucide-react';
import { useSession } from '@/hooks/useSession';

type Item = { inventoryId: number; clientId: number; clientName: string; clientPhone: string; itemNameAr: string | null;
  itemNameEn: string | null; voucherCode: string | null; purchaseDate: string; expiryDate: string | null;
  status: string; usedAt: string | null; priceCoins: number | null; notes: string | null };
type Ledger = { items: Item[]; pagination: { page: number; pageSize: number; hasMore: boolean } };
const statuses = { ACTIVE: 'نشط', USED: 'مستخدم', EXPIRED: 'منتهي', CANCELLED: 'ملغي' };
const statusLabel = (status: string) => Object.prototype.hasOwnProperty.call(statuses, status) ? statuses[status as keyof typeof statuses] : 'حالة غير معروفة';
const positiveId = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const textOrNull = (v: unknown) => v === null || typeof v === 'string';
const dateOrNull = (v: unknown) => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
function parseLedger(body: unknown, page: number): Ledger {
  if (!body || typeof body !== 'object') throw Error('INVALID_INVENTORY');
  const d = body as { ok?: boolean; items?: Item[]; pagination?: Ledger['pagination'] };
  if (d.ok !== true || !Array.isArray(d.items) || d.items.length > 50 || d.pagination?.page !== page ||
      d.pagination.pageSize !== 50 || typeof d.pagination.hasMore !== 'boolean' ||
      (d.pagination.hasMore && d.items.length !== 50)) throw Error('INVALID_INVENTORY');
  if (!d.items.every(x => x && positiveId(x.inventoryId) && positiveId(x.clientId) &&
      typeof x.clientName === 'string' && typeof x.clientPhone === 'string' &&
      textOrNull(x.itemNameAr) && textOrNull(x.itemNameEn) && textOrNull(x.voucherCode) &&
      typeof x.purchaseDate === 'string' && dateOrNull(x.purchaseDate) && dateOrNull(x.expiryDate) &&
      dateOrNull(x.usedAt) && typeof x.status === 'string' &&
      (x.priceCoins === null || (typeof x.priceCoins === 'number' && Number.isFinite(x.priceCoins) && x.priceCoins >= 0)) &&
      textOrNull(x.notes)) || new Set(d.items.map(x => x.inventoryId)).size !== d.items.length) throw Error('INVALID_INVENTORY');
  return { items: d.items, pagination: d.pagination };
}
const buttonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';
const dateLabel = (v: string | null) => v ? new Date(v).toLocaleDateString('ar-EG') : '—';
const count = new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 });

export default function InventoryPage() {
  const { user, loading: sessionLoading, isAuthenticated } = useSession();
  const userId = isAuthenticated ? user?.UserID : undefined;
  const tenantId = user?.TenantId;
  const membershipId = user?.MembershipId;
  const branchId = user?.ActiveBranchID;
  const [draft, setDraft] = useState('');
  const [statusDraft, setStatusDraft] = useState('');
  const [query, setQuery] = useState({ search: '', status: '', page: 1, revision: 0 });
  const scope = useMemo(() => ({ userId, tenantId, membershipId, branchId, query }), [userId, tenantId, membershipId, branchId, query]);
  const [result, setResult] = useState<{ scope: typeof scope; ledger: Ledger | null; error: string | null } | null>(null);
  const current = result?.scope === scope ? result : null;
  const loading = !current && (sessionLoading || !!userId);
  useEffect(() => {
    if (!scope.userId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(scope.query.page) });
    if (scope.query.search) params.set('search', scope.query.search);
    if (scope.query.status) params.set('status', scope.query.status);
    void (async () => {
      try {
        const res = await fetch('/api/admin/store/inventory?' + params, { cache: 'no-store', signal: controller.signal });
        if (!res.ok) throw Error('UNAVAILABLE');
        const ledger = parseLedger(await res.json(), scope.query.page);
        if (!controller.signal.aborted) setResult({ scope, ledger, error: null });
      } catch {
        if (!controller.signal.aborted) setResult({ scope, ledger: null, error: 'تعذر تحميل مخزون العملاء. أعد المحاولة وتأكد من الصلاحيات.' });
      }
    })();
    return () => controller.abort();
  }, [scope]);

  const navigate = (page: number, search = query.search, status = query.status) =>
    setQuery(prev => ({ page, search, status, revision: prev.revision + 1 }));
  return (
    <main dir="rtl" className="mx-auto w-full max-w-6xl space-y-5 py-4 text-foreground">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="flex items-center gap-2 text-2xl font-bold"><Package aria-hidden="true" className="size-6 text-primary" />مخزون العملاء</h1>
          <p className="mt-1 text-sm text-muted-foreground">سجل المكافآت والقسائم — للعرض فقط، دون استخدام أو إلغاء القسائم من هذه الشاشة.</p></div>
        <button type="button" className={buttonClass} disabled={loading || !userId} onClick={() => navigate(query.page)}><RefreshCw aria-hidden="true" className="size-4" />تحديث السجل</button>
      </header>
      <form className="flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-card p-4" onSubmit={e => { e.preventDefault(); navigate(1, draft.trim(), statusDraft); }}>
        <label className="min-w-0 flex-1 basis-48 text-sm font-semibold">بحث في المخزون
          <input value={draft} maxLength={100} onChange={e => setDraft(e.target.value)} placeholder="اسم العميل، الهاتف أو القسيمة" className="mt-1 block min-h-11 w-full rounded-lg border border-border bg-background px-3" />
        </label>
        <label className="text-sm font-semibold">الحالة المسجلة
          <select value={statusDraft} onChange={e => setStatusDraft(e.target.value)} className="mt-1 block min-h-11 rounded-lg border border-border bg-background px-3">
            <option value="">كل الحالات</option>{Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <button type="submit" disabled={!userId} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50"><Search aria-hidden="true" className="size-4" />بحث</button>
        <button type="button" className={buttonClass} disabled={!userId} onClick={() => { setDraft(''); setStatusDraft(''); navigate(1, '', ''); }}>مسح الفلاتر</button>
      </form>
      {(query.search || query.status) && <p className="text-sm text-muted-foreground">الفلاتر المطبقة: {query.search || 'كل العملاء'} · {statuses[query.status as keyof typeof statuses] || 'كل الحالات'}</p>}
      {loading ? <p role="status" className="rounded-xl border border-border bg-card p-4 text-sm">جاري تحميل المخزون…</p>
        : !current?.ledger ? <div role="alert" className="space-y-2 rounded-xl border border-warning/30 bg-warning-soft p-4 text-sm">
          <p>{current?.error || 'جلسة الإدارة غير متاحة.'}</p><p>تعذر التحقق من السجل؛ لا يعني ذلك أن المخزون فارغ.</p>
          {userId && <button className={buttonClass} onClick={() => navigate(query.page)}>إعادة المحاولة</button>}
        </div> : <>
          <p className="text-sm text-muted-foreground">الصفحة {query.page} · {current.ledger.items.length} عنصر معروض (حتى 50 لكل صفحة)</p>
          {current.ledger.items.length === 0 ? <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">{query.search || query.status ? 'لا توجد نتائج مطابقة للفلاتر في هذه الصفحة.' : 'لا توجد عناصر في هذه الصفحة.'}</p>
            : <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {current.ledger.items.map(item => <article key={item.inventoryId} className="min-w-0 space-y-3 rounded-2xl border border-border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0"><h2 className="break-words font-semibold">{item.itemNameAr || item.itemNameEn || 'عنصر بدون اسم'}</h2><p className="mt-1 break-words text-sm text-muted-foreground">{item.clientName} · #{item.clientId}</p></div>
                  <span className="rounded-lg border border-border bg-surface-muted px-2 py-1 text-xs font-semibold">{statusLabel(item.status)}</span>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-sm">
                  <dt className="text-muted-foreground">رمز القسيمة</dt><dd className="break-all font-mono" dir="ltr">{item.voucherCode || '—'}</dd>
                  <dt className="text-muted-foreground">تاريخ الشراء</dt><dd>{dateLabel(item.purchaseDate)}</dd>
                  <dt className="text-muted-foreground">تاريخ الانتهاء</dt><dd>{dateLabel(item.expiryDate)}</dd>
                </dl>
                <details className="border-t border-border pt-2">
                  <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-primary">عرض التفاصيل</summary>
                  <dl className="grid grid-cols-2 gap-2 text-sm">
                    <dt className="text-muted-foreground">الهاتف</dt><dd dir="ltr" className="break-all">{item.clientPhone || '—'}</dd>
                    <dt className="text-muted-foreground">تكلفة الشراء</dt><dd>{item.priceCoins === null ? '—' : count.format(item.priceCoins) + ' نقطة'}</dd>
                    <dt className="text-muted-foreground">تاريخ الاستخدام</dt><dd>{dateLabel(item.usedAt)}</dd>
                    <dt className="text-muted-foreground">رقم سجل المخزون</dt><dd>{item.inventoryId}</dd>
                  </dl>
                </details>
              </article>)}
            </div>}
          {(query.page > 1 || current.ledger.pagination.hasMore) && <nav aria-label="صفحات المخزون" className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className={buttonClass} disabled={query.page === 1} onClick={() => navigate(query.page - 1)}>السابق</button>
            <span className="text-sm tabular-nums">{query.page}</span>
            <button type="button" className={buttonClass} disabled={!current.ledger.pagination.hasMore || query.page >= 10000} onClick={() => navigate(query.page + 1)}>التالي</button>
          </nav>}
        </>}
    </main>
  );
}
