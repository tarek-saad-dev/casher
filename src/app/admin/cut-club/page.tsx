'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Crown, ShoppingBag, Package, Tag, AlertTriangle,
  RefreshCw, ArrowUpRight, Store, Gift, Settings,
} from 'lucide-react';
import Link from 'next/link';
import { useSession } from '@/hooks/useSession';

const fields = [
  'totalItems', 'activeItems', 'inactiveItems', 'featuredItems', 'outOfStockItems',
  'totalCategories', 'activeCategories', 'totalPurchases', 'totalInventoryItems',
] as const;
type StoreStats = Record<(typeof fields)[number], number>;
function isStoreStats(value: unknown): value is StoreStats {
  if (!value || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  return fields.every(key => typeof data[key] === 'number' && Number.isSafeInteger(data[key]) && (data[key] as number) >= 0);
}

const quickLinks = [
  { label: 'إدارة المتجر', detail: 'المنتجات والمكافآت المتاحة', href: '/admin/cut-club/store', icon: Store },
  { label: 'المخزون', detail: 'متابعة عناصر ومكافآت العملاء', href: '/admin/cut-club/inventory', icon: Package },
  { label: 'صناديق الغموض', detail: 'إدارة الصناديق والمحتويات', href: '/admin/cut-club/mystery-boxes', icon: Gift },
  { label: 'الإعدادات', detail: 'إعدادات نظام الولاء', href: '/admin/cut-club/settings', icon: Settings },
];
const metrics = [
  { key: 'totalItems', label: 'إجمالي عناصر المتجر', icon: Package },
  { key: 'activeItems', label: 'العناصر النشطة', icon: Tag },
  { key: 'featuredItems', label: 'العناصر المميزة', icon: Crown },
  { key: 'outOfStockItems', label: 'عناصر نفدت من المخزون', icon: AlertTriangle },
  { key: 'totalPurchases', label: 'سجلات مشتريات العملاء', icon: ShoppingBag },
  { key: 'totalInventoryItems', label: 'عناصر العملاء النشطة', icon: Gift },
] as const;
const number = new Intl.NumberFormat('ar-EG');

export default function CutClubOverviewPage() {
  const { user, loading: sessionLoading, isAuthenticated } = useSession();
  const userId = isAuthenticated ? user?.UserID : undefined;
  const tenantId = user?.TenantId;
  const membershipId = user?.MembershipId;
  const branchId = user?.ActiveBranchID;
  const [attempt, setAttempt] = useState(0);
  const scope = useMemo(() => ({ userId, tenantId, membershipId, branchId, attempt }),
    [userId, tenantId, membershipId, branchId, attempt]);
  const [result, setResult] = useState<{ scope: typeof scope; stats: StoreStats | null; error: string | null } | null>(null);
  const current = result?.scope === scope ? result : null;
  const loading = !current && (sessionLoading || !!userId);

  useEffect(() => {
    if (!scope.userId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch('/api/admin/store/stats', { signal: controller.signal, cache: 'no-store' });
        if (!res.ok) throw Error(res.status === 401 || res.status === 403 ? 'لا تتوفر صلاحية عرض إحصائيات المتجر.' : 'تعذر تحميل إحصائيات المتجر.');
        const data = await res.json();
        if (data?.ok !== true || !isStoreStats(data.stats)) throw Error('تعذر التحقق من بيانات إحصائيات المتجر.');
        if (!controller.signal.aborted) setResult({ scope, stats: data.stats, error: null });
      } catch (err) {
        if (!controller.signal.aborted) setResult({ scope, stats: null, error: err instanceof Error ? err.message : 'تعذر تحميل الإحصائيات.' });
      }
    })();
    return () => controller.abort();
  }, [scope]);

  return (
    <div dir="rtl" className="mx-auto w-full max-w-6xl space-y-6 py-3 text-foreground md:py-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
            <Crown aria-hidden="true" className="size-6" />
          </div>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight">CUT CLUB</h1>
            <p className="mt-1 text-sm text-muted-foreground">إدارة المتجر والمكافآت والولاء</p>
          </div>
        </div>
        <button type="button" disabled={loading || !userId} aria-busy={loading || undefined}
          onClick={() => setAttempt(value => value + 1)}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-4 text-sm font-semibold hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
          <RefreshCw aria-hidden="true" className={`size-4 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} />
          تحديث الإحصائيات
        </button>
      </header>

      <section aria-labelledby="club-actions" className="space-y-3">
        <h2 id="club-actions" className="text-lg font-bold">ماذا تريد أن تدير؟</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {quickLinks.map(item => (
            <Link key={item.href} href={item.href} prefetch={false}
              className="group flex min-h-24 items-start gap-3 rounded-2xl border border-border bg-card p-4 transition-colors hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring">
              <item.icon aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{item.label}</p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{item.detail}</p>
              </div>
              <ArrowUpRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          ))}
        </div>
      </section>

      <section aria-labelledby="club-summary" className="space-y-3">
        <div>
          <h2 id="club-summary" className="text-lg font-bold">ملخص المتجر والمكافآت</h2>
          <p className="mt-1 text-sm text-muted-foreground">إحصائيات المتجر العامة، وليست تقريرًا عن فرع محدد أو رصيد النقاط.</p>
        </div>
        {loading ? (
          <p role="status" className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">جاري تحميل الإحصائيات…</p>
        ) : current?.stats ? (
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            {metrics.map(item => (
              <div key={item.key} className="min-w-0 rounded-2xl border border-border bg-card p-3 sm:p-5">
                <div className="flex items-start justify-between gap-2">
                  <dt className="text-sm leading-5 text-muted-foreground">{item.label}</dt>
                  <item.icon aria-hidden="true" className={`size-5 shrink-0 ${item.key === 'outOfStockItems' && current.stats![item.key] > 0 ? 'text-warning' : 'text-primary'}`} />
                </div>
                <dd className="mt-3 break-words text-2xl font-bold tabular-nums">{number.format(current.stats![item.key])}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <div role="alert" className="space-y-2 rounded-xl border border-warning/30 bg-warning-soft p-4">
            <p className="font-semibold">{current?.error ?? 'جلسة الإدارة غير متاحة.'}</p>
            <p className="text-sm text-muted-foreground">البيانات غير متاحة، وليس معنى ذلك أن أعداد المنتجات أو المشتريات صفر. يمكنك استخدام روابط الإدارة بالأعلى.</p>
            {userId && <button type="button" onClick={() => setAttempt(value => value + 1)}
              className="min-h-11 rounded-lg border border-border bg-card px-4 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring">إعادة المحاولة</button>}
          </div>
        )}
      </section>
    </div>
  );
}
