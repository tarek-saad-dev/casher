'use client';

import { cn } from '@/lib/utils';

export type OpsFlowStepTab = { id: number; label: string };

/**
 * Compact RTL step tabs used by Queue lane/general (and aligned with Booking chip language).
 * Replaces duplicated STEPS.map blocks that shared the same selected/done/muted styles.
 */
export function OpsFlowStepTabs({
  steps,
  step,
}: {
  steps: readonly OpsFlowStepTab[];
  step: number;
}) {
  return (
    <div className="mt-3 grid auto-cols-fr grid-flow-col gap-1.5 sm:gap-2" role="list" aria-label="خطوات التدفق">
      {steps.map((s, index) => {
        const active = step === s.id;
        const done = step > s.id;
        return (
          <div
            key={s.id}
            role="listitem"
            aria-current={active ? 'step' : undefined}
            className={cn(
              'flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg border px-1.5 py-2 text-center text-xs font-semibold sm:flex-row sm:gap-2',
              active
                ? 'border-primary bg-primary-soft text-primary'
                : done
                  ? 'border-success/40 bg-success-soft text-success'
                  : 'border-border text-muted-foreground',
            )}
          >
            <span className={cn('grid size-5 shrink-0 place-items-center rounded-full border border-current text-[10px]', active && 'bg-primary text-primary-foreground border-primary')} aria-hidden="true">
              {done ? '✓' : index + 1}
            </span>
            <span className="min-w-0 break-words">{s.label}<span className="sr-only">{done ? ' — اكتملت' : active ? ' — الخطوة الحالية' : ' — لم تبدأ'}</span></span>
          </div>
        );
      })}
    </div>
  );
}
