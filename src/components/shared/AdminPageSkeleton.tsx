import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/**
 * Geometry-matched loading placeholders for admin pages (replaces
 * spinner-only full-page states). Shapes mirror the real content so the
 * layout does not jump when data lands; no fake numbers are shown.
 * Screen readers get one Arabic status line instead of the shapes.
 */

function LoadingStatus({ label }: { label: string }) {
  return (
    <span role="status" className="sr-only">
      {label}
    </span>
  );
}

/** Header bar + rows, for table/list pages. */
export function AdminTableSkeleton({
  rows = 6,
  className,
  label = 'جاري التحميل…',
}: {
  rows?: number;
  className?: string;
  label?: string;
}) {
  return (
    <div aria-busy="true" className={cn('p-3 sm:p-4', className)}>
      <LoadingStatus label={label} />
      <Skeleton className="mb-3 h-10 w-full rounded-lg" />
      <div className="space-y-2">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 rounded-lg border border-border/60 px-3 py-3">
            <Skeleton className="size-9 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3.5 w-2/5 max-w-48" />
              <Skeleton className="h-3 w-3/5 max-w-64" />
            </div>
            <Skeleton className="hidden h-6 w-16 shrink-0 rounded-full sm:block" />
            <Skeleton className="h-6 w-12 shrink-0 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Stacked wide cards, for card-list pages (e.g. branches). */
export function AdminCardListSkeleton({
  cards = 3,
  className,
  label = 'جاري التحميل…',
}: {
  cards?: number;
  className?: string;
  label?: string;
}) {
  return (
    <div aria-busy="true" className={cn('space-y-3', className)}>
      <LoadingStatus label={label} />
      {Array.from({ length: cards }).map((_, i) => (
        <div key={i} className="rounded-2xl border border-border px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <Skeleton className="h-5 w-40 max-w-full" />
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
          <Skeleton className="mt-3 h-3.5 w-3/5 max-w-md" />
          <Skeleton className="mt-2 h-3 w-2/5 max-w-sm" />
          <div className="mt-4 flex gap-2">
            <Skeleton className="h-9 w-24 rounded-md" />
            <Skeleton className="h-9 w-24 rounded-md" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** KPI strip + panel/table, for dashboard/report pages. */
export function AdminKpiTableSkeleton({
  kpis = 4,
  rows = 5,
  className,
  label = 'جاري التحميل…',
}: {
  kpis?: number;
  rows?: number;
  className?: string;
  label?: string;
}) {
  return (
    <div aria-busy="true" className={cn('space-y-4', className)}>
      <LoadingStatus label={label} />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {Array.from({ length: kpis }).map((_, i) => (
          <Skeleton key={i} className="h-24 w-full rounded-xl" />
        ))}
      </div>
      <AdminTableSkeleton rows={rows} className="rounded-xl border border-border p-3 sm:p-4" label={label} />
    </div>
  );
}
