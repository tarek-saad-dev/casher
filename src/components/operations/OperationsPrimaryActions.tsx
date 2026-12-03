import { CalendarPlus, ChevronDown, Loader2, Plus, TicketPlus, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export interface OperationsPrimaryActionsProps {
  onCreateQueue: () => void;
  onFindNearestQueue?: () => void;
  onQuickQueue?: () => void;
  quickQueueLoading?: boolean;
  onCreateBooking: () => void;
  className?: string;
}

export function OperationsPrimaryActions({
  onCreateQueue,
  onFindNearestQueue,
  onQuickQueue,
  quickQueueLoading,
  onCreateBooking,
  className,
}: OperationsPrimaryActionsProps) {
  const actionClass = 'h-11 flex-1 gap-2 whitespace-nowrap md:h-9 md:flex-none';
  const menuItemClass = 'min-h-11 gap-2 cursor-pointer';

  return (
    <div className={cn('flex items-center gap-2', className)}>
      <DropdownMenu dir="rtl" modal={false}>
        <DropdownMenuTrigger asChild>
          <Button type="button" className={actionClass} aria-busy={quickQueueLoading || undefined}>
            {quickQueueLoading ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <TicketPlus aria-hidden />
            )}
            الدور
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48" dir="rtl">
          <DropdownMenuItem className={menuItemClass} onSelect={onCreateQueue}>
            <Plus className="size-4" aria-hidden />
            إنشاء دور
          </DropdownMenuItem>
          {onFindNearestQueue && (
            <DropdownMenuItem className={menuItemClass} onSelect={onFindNearestQueue}>
              <Zap className="size-4" aria-hidden />
              إيجاد أقرب دور
            </DropdownMenuItem>
          )}
          {onQuickQueue && (
            <DropdownMenuItem
              className={menuItemClass}
              onSelect={onQuickQueue}
              disabled={quickQueueLoading}
            >
              <TicketPlus className="size-4" aria-hidden />
              {quickQueueLoading ? 'جارٍ إنشاء الدور السريع…' : 'دور سريع'}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Button type="button" variant="outline" className={actionClass} onClick={onCreateBooking}>
        <CalendarPlus aria-hidden />
        الحجز
      </Button>
    </div>
  );
}
