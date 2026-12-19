'use client';

export function CardSkeleton() {
  return (
    <div className="rounded-xl border border-border bg-surface-muted p-6 animate-pulse">
      <div className="flex items-start justify-between">
        <div className="flex-1 space-y-3">
          <div className="h-4 w-24 bg-surface-muted rounded" />
          <div className="h-8 w-32 bg-surface-muted rounded" />
        </div>
        <div className="h-12 w-12 bg-surface-muted rounded-lg" />
      </div>
    </div>
  );
}

export function TableSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 p-4 rounded-lg bg-surface-muted animate-pulse">
          <div className="h-10 w-10 bg-surface-muted rounded-full" />
          <div className="flex-1 space-y-2">
            <div className="h-4 w-3/4 bg-surface-muted rounded" />
            <div className="h-3 w-1/2 bg-surface-muted rounded" />
          </div>
          <div className="h-8 w-24 bg-surface-muted rounded" />
        </div>
      ))}
    </div>
  );
}

const chartHeights = [60, 80, 45, 90, 70, 55, 85];

export function ChartSkeleton() {
  return (
    <div className="h-64 rounded-xl border border-border bg-surface-muted p-6 animate-pulse">
      <div className="h-full flex items-end justify-between gap-2">
        {chartHeights.map((height, i) => (
          <div
            key={i}
            className="flex-1 bg-surface-muted rounded-t"
            style={{ height: `${height}%` }}
          />
        ))}
      </div>
    </div>
  );
}
