'use client';

import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  WORKFORCE_UI_STATUS_AR,
  type WorkforceUiStatusKey,
} from '@/lib/availability/workforceUiLabels';

const STATUS_CLASS: Record<WorkforceUiStatusKey, string> = {
  available: 'bg-success-soft text-success border-success/40',
  partially_available: 'bg-warning-soft text-warning border-warning/40',
  day_closed: 'bg-destructive-soft text-destructive border-destructive/40',
  absent: 'bg-destructive-soft text-destructive border-destructive/40',
  day_off: 'bg-info-soft text-info border-info/40',
  no_schedule: 'bg-muted-foreground/20 text-foreground border-border/40',
  outside_hours: 'bg-warning-soft text-warning border-warning/40',
  unavailable: 'bg-muted-foreground/30 text-foreground border-border/40',
  scheduled_elsewhere: 'bg-brand-soft text-brand border-brand/40',
};

export function AvailabilityStatusBadge({
  statusKey,
  labelAr,
}: {
  statusKey: WorkforceUiStatusKey;
  labelAr?: string;
}) {
  return (
    <Badge
      variant="outline"
      className={cn('font-medium', STATUS_CLASS[statusKey])}
      aria-label={`الحالة: ${labelAr ?? WORKFORCE_UI_STATUS_AR[statusKey]}`}
    >
      {labelAr ?? WORKFORCE_UI_STATUS_AR[statusKey]}
    </Badge>
  );
}
