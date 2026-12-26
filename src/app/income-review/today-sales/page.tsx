'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import PageHeader from '@/components/shared/PageHeader';
import KpiCard from '@/components/shared/KpiCard';
import EmptyState from '@/components/shared/EmptyState';
import { AdminKpiTableSkeleton } from '@/components/shared/AdminPageSkeleton';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  TrendingUp,
  Receipt,
  Users,
  CreditCard,
  Search,
  Download,
  Printer,
  Edit3,
  Calendar,
  RotateCcw,
} from 'lucide-react';
import type { TodaySalesData, TodaySaleTransaction } from '@/lib/types/today-sales';

/**
 * Real data only: GET /api/sales/today (same endpoint as /sales/today).
 * This page previously rendered hardcoded mock sales; do not reintroduce
 * placeholder numbers — missing data shows "—" / empty / error states.
 */

const money = (value: number) =>
  `${new Intl.NumberFormat('ar-EG-u-nu-latn', { maximumFractionDigits: 2 }).format(value)} ج.م`;

const serviceCount = (txn: TodaySaleTransaction) =>
  txn.services ? txn.services.split(',').filter((s) => s.trim()).length : 0;

function exportCsv(rows: TodaySaleTransaction[], date: string) {
  const header = ['رقم الفاتورة', 'الوقت', 'العميل', 'الحلاق', 'طريقة الدفع', 'الخدمات', 'القيمة'];
  const escape = (v: string | number) => `"${String(v).replaceAll('"', '""')}"`;
  const lines = rows.map((t) =>
    [t.invId, t.invTime, t.clientName ?? '', t.barbers, t.paymentMethod, t.services, t.totalAmount]
      .map(escape)
      .join(','),
  );
  const blob = new Blob(['\uFEFF' + [header.map(escape).join(','), ...lines].join('\n')], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `today-sales-${date}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function TodaySalesPage() {
  const [data, setData] = useState<TodaySalesData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const requestRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/sales/today', { signal: controller.signal });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        setError(errorData.error || 'فشل تحميل مبيعات اليوم');
        return;
      }
      const result = (await response.json()) as TodaySalesData;
      if (!controller.signal.aborted) setData(result);
    } catch {
      if (controller.signal.aborted) return;
      setError('خطأ في الاتصال بالخادم — تحقق من الشبكة وحاول مجددًا');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => requestRef.current?.abort();
  }, [load]);

  const rows = useMemo(() => {
    const all = data?.transactions ?? [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return all;
    return all.filter((t) =>
      [String(t.invId), t.clientName ?? '', t.barbers, t.paymentMethod, t.services]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }, [data, searchTerm]);

  const kpi = data?.kpi;

  return (
    <div className="mx-auto max-w-7xl p-3 sm:p-6" dir="rtl">
      <PageHeader title="مبيعات اليوم" description="مراجعة وتحليل مبيعات اليوم بشكل مفصل">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 gap-2 md:min-h-0"
            onClick={() => void load()}
            disabled={loading}
          >
            <RotateCcw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden />
            تحديث
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 gap-2 md:min-h-0"
            disabled={!data || rows.length === 0}
            onClick={() => data && exportCsv(rows, data.date)}
          >
            <Download className="h-4 w-4" aria-hidden />
            تصدير
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 gap-2 md:min-h-0"
            disabled={!data}
            onClick={() => window.print()}
          >
            <Printer className="h-4 w-4" aria-hidden />
            طباعة
          </Button>
        </div>
      </PageHeader>

      <div className="mb-6 flex items-center gap-2 text-muted-foreground">
        <Calendar className="h-4 w-4" aria-hidden />
        <span className="text-sm">
          {data
            ? new Date(data.date).toLocaleDateString('ar-EG-u-nu-latn', {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric',
              })
            : '—'}
        </span>
      </div>

      {loading && !data ? (
        <AdminKpiTableSkeleton kpis={4} rows={6} label="جاري تحميل مبيعات اليوم…" />
      ) : error && !data ? (
        <EmptyState
          kind="error"
          title="تعذر تحميل مبيعات اليوم"
          description={error}
          action={{ label: 'إعادة المحاولة', onClick: () => void load() }}
        />
      ) : data && kpi ? (
        <>
          {error ? (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm text-destructive"
            >
              {error} — البيانات المعروضة هي آخر نسخة محمّلة.
            </div>
          ) : null}

          <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              title="إجمالي المبيعات"
              value={money(kpi.totalSales)}
              subtitle="جميع مبيعات اليوم"
              icon={<TrendingUp className="h-5 w-5" />}
              variant="primary"
            />
            <KpiCard
              title="عدد الفواتير"
              value={kpi.invoiceCount}
              subtitle="عدد العمليات المنجزة"
              icon={<Receipt className="h-5 w-5" />}
              variant="success"
            />
            <KpiCard
              title="متوسط الفاتورة"
              value={money(kpi.averageInvoice)}
              subtitle="متوسط قيمة الفاتورة"
              icon={<CreditCard className="h-5 w-5" />}
            />
            <KpiCard
              title="أفضل موظف"
              value={kpi.topBarber ?? '—'}
              subtitle="الحلاق الأكثر مبيعاً"
              icon={<Users className="h-5 w-5" />}
              variant="warning"
            />
          </div>

          <div className="mb-6 rounded-xl border border-border bg-card p-4">
            <div className="relative flex-1">
              <Search
                className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                placeholder="بحث برقم الفاتورة أو العميل أو الحلاق…"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                aria-label="بحث في فواتير اليوم"
                className="min-h-11 ps-10 md:min-h-0"
              />
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-border bg-card">
            {rows.length === 0 ? (
              <div className="px-4 py-16 text-center text-muted-foreground">
                {searchTerm ? 'لا توجد فواتير مطابقة للبحث' : 'لا توجد مبيعات مسجلة اليوم بعد'}
              </div>
            ) : (
              <>
                {/* Mobile cards (<md): same data/action as the table below. */}
                <div className="space-y-3 p-3 md:hidden" aria-label="فواتير اليوم">
                  {rows.map((txn) => (
                    <article key={txn.invId} className="rounded-xl border border-border p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="break-words font-medium text-foreground">
                            {txn.clientName || 'عميل غير مسجل'}
                          </div>
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            <bdi dir="ltr" className="tabular-nums">
                              #{txn.invId}
                            </bdi>
                            {' · '}
                            <bdi dir="ltr" className="tabular-nums">
                              {txn.invTime}
                            </bdi>
                          </div>
                        </div>
                        <div className="text-end font-bold text-foreground">
                          <bdi>{money(txn.totalAmount)}</bdi>
                        </div>
                      </div>
                      <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                        <div className="min-w-0">
                          <dt className="text-xs text-muted-foreground">الحلاق</dt>
                          <dd className="mt-1 break-words text-foreground">{txn.barbers || '—'}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-xs text-muted-foreground">طريقة الدفع</dt>
                          <dd className="mt-1">
                            <Badge variant="outline">{txn.paymentMethod}</Badge>
                          </dd>
                        </div>
                        <div className="col-span-2 min-w-0">
                          <dt className="text-xs text-muted-foreground">
                            الخدمات (<bdi className="tabular-nums">{serviceCount(txn)}</bdi>)
                          </dt>
                          <dd className="mt-1 break-words text-muted-foreground">
                            {txn.services || '—'}
                          </dd>
                        </div>
                      </dl>
                      <Link
                        href={`/income/pos?edit=${txn.invId}`}
                        className={cn(
                          buttonVariants({ variant: 'ghost' }),
                          'mt-2 min-h-11 w-full touch-manipulation',
                        )}
                      >
                        <Edit3 className="ms-1.5 h-4 w-4" aria-hidden />
                        تعديل الفاتورة
                      </Link>
                    </article>
                  ))}
                </div>

                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-muted/50">
                        <th className="px-4 py-3 text-right font-medium text-muted-foreground">رقم الفاتورة</th>
                        <th className="px-4 py-3 text-right font-medium text-muted-foreground">الوقت</th>
                        <th className="px-4 py-3 text-right font-medium text-muted-foreground">العميل</th>
                        <th className="px-4 py-3 text-right font-medium text-muted-foreground">الحلاق</th>
                        <th className="px-4 py-3 text-right font-medium text-muted-foreground">طريقة الدفع</th>
                        <th className="px-4 py-3 text-right font-medium text-muted-foreground">عدد الخدمات</th>
                        <th className="px-4 py-3 text-right font-medium text-muted-foreground">القيمة</th>
                        <th className="px-4 py-3 text-right font-medium text-muted-foreground">الإجراءات</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((txn) => (
                        <tr key={txn.invId} className="border-b border-border/60 hover:bg-muted/40">
                          <td className="px-4 py-3 font-medium">
                            <bdi dir="ltr" className="tabular-nums">
                              #{txn.invId}
                            </bdi>
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">
                            <bdi dir="ltr" className="tabular-nums">
                              {txn.invTime}
                            </bdi>
                          </td>
                          <td className="px-4 py-3">{txn.clientName || 'عميل غير مسجل'}</td>
                          <td className="px-4 py-3">
                            <Badge variant="outline">{txn.barbers || '—'}</Badge>
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant="secondary">{txn.paymentMethod}</Badge>
                          </td>
                          <td className="px-4 py-3 text-center">
                            <bdi className="tabular-nums">{serviceCount(txn)}</bdi>
                          </td>
                          <td className="px-4 py-3 font-medium">
                            <bdi>{money(txn.totalAmount)}</bdi>
                          </td>
                          <td className="px-4 py-3">
                            <Link
                              href={`/income/pos?edit=${txn.invId}`}
                              aria-label={`تعديل الفاتورة ${txn.invId}`}
                              className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }))}
                            >
                              <Edit3 className="h-4 w-4 text-muted-foreground" aria-hidden />
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            <div className="flex items-center justify-between border-t border-border px-4 py-3">
              <span className="text-sm text-muted-foreground">
                إجمالي: <span className="font-medium text-foreground">{rows.length}</span> فاتورة
                {searchTerm ? ' (مطابقة للبحث)' : ''}
              </span>
              <span className="text-sm text-muted-foreground">
                المجموع:{' '}
                <span className="font-medium text-foreground">
                  <bdi>{money(rows.reduce((sum, t) => sum + t.totalAmount, 0))}</bdi>
                </span>
              </span>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
