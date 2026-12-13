'use client';

import { AlertCircle, CheckCircle2, ClipboardList, Lock, Loader2 } from 'lucide-react';

interface ManagerDayOverviewProps {
  workDate: string;
  scopeLabel: string;
  current: boolean;
  loading: boolean;
  error: string;
  dirtyCount: number;
  reviewCount: number;
  saving: boolean;
  blocked: boolean;
}

export default function ManagerDayOverview({
  workDate, scopeLabel, current, loading, error, dirtyCount, reviewCount, saving, blocked,
}: ManagerDayOverviewProps) {
  const showCounts = current && !loading;
  const readiness = loading ? 'جاري تحميل الحضور'
    : error ? 'راجع الخطأ قبل القفل'
      : !current ? 'الحضور غير محمل لهذا الاختيار'
        : saving ? 'جاري حفظ أو تحديث الحضور'
          : dirtyCount > 0 ? 'احفظ التعديلات أولًا'
            : blocked ? 'انتظر اكتمال المراجعة'
              : 'يمكن مراجعة وتأكيد القفل';
  const actionClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';

  return (
    <section aria-label="ملخص مراجعة اليوم" className="rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-foreground">مراجعة يوم العمل</h2>
          <p className="mt-1 text-sm text-muted-foreground"><time dateTime={workDate}>{workDate}</time> · {scopeLabel}</p>
        </div>
        <p role="status" className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium ${blocked ? 'border-warning/25 bg-warning-soft text-foreground' : 'border-success/25 bg-success-soft text-success'}`}>
          {loading || saving ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" /> : blocked ? <AlertCircle className="size-4 shrink-0" aria-hidden="true" /> : <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />}
          {readiness}
        </p>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-2">
        <div className="min-w-0 rounded-lg border border-border bg-surface p-3">
          <dt className="text-xs text-muted-foreground">صفوف تحتاج مراجعة الحضور</dt>
          <dd className={`mt-1 text-2xl font-bold tabular-nums ${showCounts && reviewCount > 0 ? 'text-warning' : 'text-foreground'}`}>{showCounts ? reviewCount : '—'}</dd>
        </div>
        <div className="min-w-0 rounded-lg border border-border bg-surface p-3">
          <dt className="text-xs text-muted-foreground">صفوف بتعديلات غير محفوظة</dt>
          <dd className={`mt-1 text-2xl font-bold tabular-nums ${showCounts && dirtyCount > 0 ? 'text-warning' : 'text-foreground'}`}>{showCounts ? dirtyCount : '—'}</dd>
        </div>
      </dl>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">الأعداد تخص نطاق الحضور المعروض. القفل التلقائي يشمل جميع الفروع النشطة في المنشأة، وقد يستكمل الحضور الناقص بالقيم الافتراضية. الجاهزية هنا ليست إثباتًا أن اليوم اتقفل.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <a href="#manager-attendance-review" className={actionClass}><ClipboardList className="size-4" aria-hidden="true" /> مراجعة الحضور</a>
        <a href="#manager-day-close" className={actionClass}><Lock className="size-4" aria-hidden="true" /> مراجعة القفل</a>
      </div>
    </section>
  );
}
