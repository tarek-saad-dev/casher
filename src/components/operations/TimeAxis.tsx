'use client';

import { generateOperationalHours, formatOperationalHour, HOUR_CELL_HEIGHT } from './schedulerUtils';
import { OPS_LAYOUT } from './operationsLayout.constants';
import { cn } from '@/lib/utils';

interface Props {
  headerHeight?: number;
  axisWidth?: number;
  className?: string;
}

export function TimeAxis({
  headerHeight = OPS_LAYOUT.HEADER_HEIGHT,
  axisWidth = OPS_LAYOUT.TIME_AXIS_WIDTH,
  className,
}: Props) {
  const hours = generateOperationalHours();

  return (
    <div
      className={cn(
        'sticky start-0 z-30 flex shrink-0 flex-col border-border/80 bg-card',
        className,
      )}
      style={{
        width: axisWidth,
        borderInlineStartWidth: 1,
      }}
    >
      <div
        className="sticky top-0 z-10 flex shrink-0 items-center justify-center border-b border-border/80 bg-card px-0.5 text-center text-[10px] font-semibold text-muted-foreground md:text-xs"
        style={{ height: headerHeight }}
      >
        الوقت
      </div>

      {hours.map((hour) => {
        const isNextDay = hour >= 24;
        const isMajorHour = hour % 1 === 0;

        return (
          <div
            key={hour}
            className="relative shrink-0 border-b border-border/40"
            style={{ height: HOUR_CELL_HEIGHT }}
          >
            {/* 30-minute guide */}
            <div
              className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-border/25"
              aria-hidden
            />

            <div
              className={cn(
                'flex items-start justify-center px-0.5 pt-1 text-center md:px-1 md:pt-2',
                isMajorHour ? 'text-[10px] font-bold tabular-nums text-foreground md:text-xs' : 'text-[9px] tabular-nums text-muted-foreground md:text-[11px]',
              )}
            >
              <span className={isNextDay ? 'text-primary' : undefined} aria-label={`${formatOperationalHour(hour)}${isNextDay ? ' — اليوم التالي' : ''}`}>
                {formatOperationalHour(hour)}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
