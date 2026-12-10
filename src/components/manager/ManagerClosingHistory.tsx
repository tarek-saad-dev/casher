'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CheckCircle2, AlertCircle, CalendarDays, RefreshCw } from 'lucide-react';

type History = {
  available: boolean;
  month: string;
  lastSuccessfulWorkDate: string | null;
  days: Array<{ date: string; success: boolean }>;
};

function dateLabel(date: string) {
  return new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${date}T12:00:00Z`));
}

function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isHistory(value: unknown, month: string): value is History {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<History>;
  if (data.month !== month || typeof data.available !== 'boolean' ||
    (data.lastSuccessfulWorkDate !== null && !isDate(data.lastSuccessfulWorkDate)) || !Array.isArray(data.days)) return false;
  const seen = new Set<string>();
  return data.days.every(day => {
    if (!day || !isDate(day.date) || !day.date.startsWith(month + '-') || typeof day.success !== 'boolean' || seen.has(day.date)) return false;
    seen.add(day.date);
    return true;
  });
}

function attemptLabel(success: boolean | undefined) {
  return success === true ? 'آخر محاولة ناجحة' : success === false ? 'آخر محاولة لم تكتمل' : 'لا توجد محاولة مسجّلة';
}

export default function ManagerClosingHistory({ workDate, revision = 0 }: { workDate: string; revision?: number }) {
  const month = workDate.slice(0, 7);
  const [retry, setRetry] = useState(0);
  const scope = useMemo(() => ({ month, revision, retry }), [month, revision, retry]);
  const [result, setResult] = useState<{ scope: typeof scope; history: History | null; error: string | null } | null>(null);
  const currentResult = result?.scope === scope ? result : null;
  const history = currentResult?.history ?? null;
  const error = currentResult?.error;
  const pending = !currentResult;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/admin/hr/closing-history?month=${encodeURIComponent(scope.month)}`, { cache: 'no-store', signal: controller.signal });
        const data: unknown = await response.json();
        if (!response.ok) throw new Error((data as { error?: string })?.error || 'تعذر تحميل سجل القفل');
        if (!isHistory(data, scope.month)) throw new Error('تعذر التحقق من سجل الشهر المحدد');
        if (!controller.signal.aborted) setResult({ scope, history: data, error: null });
      } catch (cause) {
        if (!controller.signal.aborted) setResult({ scope, history: null, error: cause instanceof Error ? cause.message : 'تعذر تحميل سجل القفل' });
      }
    }
    void load();
    return () => controller.abort();
  }, [scope]);

  const [year, monthNumber] = month.split('-').map(Number);
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const records = new Map(history?.days.map(day => [day.date, day.success]));
  const successful = history?.days.filter(day => day.success).length ?? 0;
  const incomplete = history?.days.filter(day => !day.success).length ?? 0;
  const selected = records.get(workDate);
  return (
    <section aria-label="سجل قفل اليوم" className="min-w-0 rounded-2xl border border-border bg-card p-3 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarDays className="size-5 shrink-0 text-primary" aria-hidden="true" />
          <h2 className="text-lg font-bold text-foreground">قفل اليوم · {month}</h2>
        </div>
        <Button variant="outline" size="sm" type="button" className="min-h-11" disabled={pending} onClick={() => setRetry(value => value + 1)}><RefreshCw className="size-4" aria-hidden="true" /> تحديث السجل</Button>
      </div>
      {pending ? <p role="status" aria-busy="true" className="py-4 text-sm text-muted-foreground">جاري تحميل آخر قفل...</p>
        : error ? <p role="alert" className="rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-sm text-destructive">{error}</p>
          : !history?.available ? <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">سجل القفل التلقائي غير متاح لهذه المنشأة.</p>
            : <>
              <div className="mb-3 grid gap-2 sm:grid-cols-2">
                <div className="min-w-0 rounded-lg border border-border bg-surface p-3">
                  <p className="text-xs text-muted-foreground">آخر قفل ناجح مسجّل</p>
                  <p className="mt-1 break-words text-sm font-semibold text-foreground">
                    {history.lastSuccessfulWorkDate ? <>آخر قفل تلقائي ناجح: <time dateTime={history.lastSuccessfulWorkDate}>{dateLabel(history.lastSuccessfulWorkDate)}</time></> : 'لا يوجد قفل تلقائي ناجح مسجّل حتى الآن'}
                  </p>
                </div>
                <div className="min-w-0 rounded-lg border border-border bg-surface p-3">
                  <p className="text-xs text-muted-foreground">يوم العمل المحدد · {workDate}</p>
                  <p className={`mt-1 flex items-center gap-2 break-words text-sm font-semibold ${selected === true ? 'text-success' : selected === false ? 'text-warning' : 'text-muted-foreground'}`}>
                    {selected === true ? <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" /> : selected === false ? <AlertCircle className="size-4 shrink-0" aria-hidden="true" /> : null}
                    {attemptLabel(selected)}
                  </p>
                </div>
              </div>
              <dl className="mb-4 grid grid-cols-3 gap-2 text-center">
                <div className="min-w-0 rounded-lg border border-success/25 bg-success-soft p-2 sm:p-3">
                  <dt className="text-xs text-foreground">أيام آخر محاولاتها ناجحة</dt><dd className="mt-1 text-xl font-bold tabular-nums text-success">{successful}</dd>
                </div>
                <div className="min-w-0 rounded-lg border border-warning/25 bg-warning-soft p-2 sm:p-3">
                  <dt className="text-xs text-foreground">أيام آخر محاولاتها لم تكتمل</dt><dd className="mt-1 text-xl font-bold tabular-nums text-warning">{incomplete}</dd>
                </div>
                <div className="min-w-0 rounded-lg border border-border bg-muted p-2 sm:p-3">
                  <dt className="text-xs text-foreground">أيام بلا محاولة مسجّلة</dt><dd className="mt-1 text-xl font-bold tabular-nums text-muted-foreground">{count - successful - incomplete}</dd>
                </div>
              </dl>
              <div className="mb-2 flex flex-wrap gap-x-3 gap-y-2 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-success" aria-hidden="true" />آخر محاولة ناجحة</span>
                <span className="inline-flex items-center gap-1.5"><i className="size-2.5 rounded-sm border border-dashed border-warning bg-warning-soft" aria-hidden="true" />آخر محاولة لم تكتمل</span>
                <span className="inline-flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-muted-foreground/30" aria-hidden="true" />لا توجد محاولة مسجّلة</span>
              </div>
              <div role="list" aria-label="حالة القفل لكل يوم في الشهر" className="grid grid-cols-7 gap-1.5 lg:flex lg:h-32 lg:items-end lg:border-b lg:border-border">
                {Array.from({ length: count }, (_, index) => {
                  const date = `${month}-${String(index + 1).padStart(2, '0')}`;
                  const success = records.get(date);
                  const label = attemptLabel(success);
                  return <div key={date} role="listitem" aria-label={`${date}: ${label}`} title={`${dateLabel(date)} — ${label}`} className={`relative flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-md border p-1 lg:h-full lg:flex-1 lg:justify-end lg:border-0 lg:p-0 ${success === true ? 'border-success/25 bg-success-soft lg:bg-transparent' : success === false ? 'border-dashed border-warning bg-warning-soft lg:bg-transparent' : 'border-border bg-muted lg:bg-transparent'} ${date === workDate ? 'ring-2 ring-inset ring-ring' : ''}`}>
                    <div className="hidden h-24 w-full items-end lg:flex" aria-hidden="true">
                      <div className={`w-full rounded-t-sm ${success === true ? 'h-full bg-success' : success === false ? 'h-full border border-dashed border-warning bg-warning-soft' : 'h-1 bg-muted-foreground/30'}`} />
                    </div>
                    <span className="text-xs font-medium tabular-nums text-foreground lg:text-[10px]">{index + 1}</span>
                    <span aria-hidden="true" className={`text-xs font-bold leading-none lg:hidden ${success === true ? 'text-success' : success === false ? 'text-warning' : 'text-muted-foreground'}`}>{success === true ? '✓' : success === false ? '!' : '—'}</span>
                  </div>;
                })}
              </div>
              <p className="mt-3 text-xs leading-relaxed text-muted-foreground">التاريخ هو يوم العمل الذي اتقفل، والجراف يعرض آخر محاولة لكل يوم. اليوم الرمادي ليس دليلًا على أن اليوم مفتوح؛ قد لا يكون له سجل قفل تلقائي. العد يشمل كل أيام الشهر، بما فيها الأيام القادمة.</p>
            </>}
    </section>
  );
}
