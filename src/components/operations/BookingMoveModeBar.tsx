'use client';

import { Scissors, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { BookingMoveSession } from '@/lib/bookingDragReschedule';
import { formatTimeRange } from './schedulerUtils';

interface Props {
  session: BookingMoveSession;
  onCancel: () => void;
  onReturnToOriginal?: () => void;
}

export function BookingMoveModeBar({ session, onCancel, onReturnToOriginal }: Props) {
  const timeRange = formatTimeRange(session.originalStartAt, session.originalEndAt);
  const serviceLabel = session.packageName ?? session.serviceNames?.[0] ?? session.originalEmpName;

  return (
    <div
      className="sticky top-0 z-30 shrink-0 border-b border-primary/30 bg-card px-3 py-2 shadow-sm"
      role="region"
      aria-label={`نقل موعد ${session.customerName}`}
    >
      <div className="flex flex-wrap items-center gap-2 md:gap-3">
        <div className="flex min-w-0 basis-full items-start gap-2 md:flex-1 md:basis-auto">
          <div className="flex size-5 shrink-0 items-center justify-center rounded-md border border-primary/40 bg-primary/10 text-primary md:size-9 md:rounded-lg">
            <Scissors className="size-3 md:size-4" aria-hidden />
          </div>
          <div className="min-w-0 flex-1" role="status" aria-live="polite">
            <p className="break-words text-xs font-bold text-foreground md:text-sm">
              نقل موعد {session.customerName}
            </p>
            <p className="break-words text-xs text-muted-foreground">
              الموعد الأصلي: {timeRange} · {session.durationMinutes} دقيقة · {serviceLabel}
            </p>
            <p className="mt-1 text-xs font-medium text-primary">
              اختر وقتًا متاحًا مع الصنايعي نفسه أو صنايعي آخر
            </p>
          </div>
        </div>

        <div className="flex w-full flex-wrap items-center justify-end gap-2 md:w-auto md:shrink-0">
          {onReturnToOriginal && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 flex-1 text-xs md:flex-none"
              onClick={onReturnToOriginal}
            >
              العودة للموعد الأصلي
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 flex-1 gap-1 px-3 text-xs md:flex-none"
            onClick={onCancel}
          >
            <X className="size-3.5" />
            إلغاء النقل
          </Button>
        </div>
      </div>
    </div>
  );
}
