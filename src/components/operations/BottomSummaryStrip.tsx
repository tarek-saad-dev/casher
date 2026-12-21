'use client';

import { Clock, Users, Calendar } from 'lucide-react';
import { cn } from '@/lib/utils';

interface Props {
  nextAvailableBarber?: { name: string; time: string } | null;
  totalWaiting: number;
  totalBookings: number;
  className?: string;
}

/* Declutter (Worker E): three boxed stat chips + colour legend competed with
   the board. Now one quiet inline line (next / waiting / bookings); the
   legend is demoted to xl screens only, where there is spare width.
   Same numbers, no data removed. */
export function BottomSummaryStrip({
  nextAvailableBarber,
  totalWaiting,
  totalBookings,
  className,
}: Props) {
  return (
    <div
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border/60 bg-card/60 px-3 py-1.5 text-xs max-md:hidden',
        className,
      )}
    >
      <span className="flex items-center gap-1.5">
        <Clock className="size-3.5 text-primary" aria-hidden />
        <span className="text-muted-foreground">التالي:</span>
        <span className="font-medium text-foreground">
          {nextAvailableBarber ? (
            <>
              {nextAvailableBarber.name}
              <span className="mx-1 text-primary">•</span>
              {nextAvailableBarber.time}
            </>
          ) : (
            <span className="text-muted-foreground/60">—</span>
          )}
        </span>
      </span>

      <span className="flex items-center gap-1.5">
        <Users className="size-3.5 text-warning" aria-hidden />
        <span className="font-bold text-warning">{totalWaiting}</span>
        <span className="text-muted-foreground">منتظر</span>
      </span>

      <span className="flex items-center gap-1.5">
        <Calendar className="size-3.5 text-info" aria-hidden />
        <span className="font-bold text-info">{totalBookings}</span>
        <span className="text-muted-foreground">حجز</span>
      </span>

      <div className="ms-auto hidden items-center gap-3 text-[11px] xl:flex" aria-label="دليل ألوان اللوحة">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-primary" aria-hidden />
          <span className="text-muted-foreground">خدمة</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm border border-primary bg-transparent" aria-hidden />
          <span className="text-muted-foreground">حجز</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm border border-muted-foreground/40 bg-surface-muted" aria-hidden />
          <span className="text-muted-foreground">دور</span>
        </span>
      </div>
    </div>
  );
}
