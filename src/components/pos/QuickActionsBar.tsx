'use client';

import type { LucideIcon } from 'lucide-react';
import {
  ArrowLeftRight,
  CircleMinus,
  CirclePlus,
  HandCoins,
  History,
  MessageCircle,
  MoreHorizontal,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export type QuickActionId =
  | 'payment-transfer'
  | 'quick-expense'
  | 'quick-income'
  | 'tips'
  | 'recent-invoices'
  | 'quick-whatsapp';

interface QuickActionConfig {
  id: QuickActionId;
  label: string;
  shortLabel?: string;
  icon: LucideIcon;
  title?: string;
}

/* Declutter (Worker E): only the during-shift frequent actions stay in the
   strip; rarer money/admin actions live in the «المزيد» overflow menu.
   Nothing is removed — every id still fires the same onAction handler. */
const PRIMARY_ACTIONS: QuickActionConfig[] = [
  { id: 'quick-expense', label: 'إضافة مصروف فوري', shortLabel: 'مصروف', icon: CircleMinus, title: 'تسجيل مصروف سريع' },
  { id: 'tips', label: 'تبس', icon: HandCoins, title: 'تسجيل تبس من فرق الدفع للحلاق' },
  { id: 'recent-invoices', label: 'آخر الفواتير', shortLabel: 'الفواتير', icon: History, title: 'عرض آخر الفواتير' },
];

const OVERFLOW_ACTIONS: QuickActionConfig[] = [
  { id: 'quick-income', label: 'إضافة إيراد فوري', icon: CirclePlus, title: 'تسجيل إيراد سريع' },
  { id: 'payment-transfer', label: 'تحويل بين طرق الدفع', icon: ArrowLeftRight, title: 'تحويل مبالغ بين طرق الدفع' },
  { id: 'quick-whatsapp', label: 'رسالة واتساب سريعة', icon: MessageCircle, title: 'إرسال رسالة ترحيب على واتساب' },
];

interface QuickActionsBarProps {
  onAction: (actionId: QuickActionId) => void;
  className?: string;
}

const actionBtnClass = cn(
  'flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5',
  'rounded-lg border border-border bg-surface px-2',
  'text-xs font-medium text-foreground transition-colors',
  'hover:border-primary/40 hover:bg-primary/10 hover:text-primary',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
  'sm:text-sm',
);

export default function QuickActionsBar({ onAction, className }: QuickActionsBarProps) {
  return (
    <div
      className={cn('rounded-xl border border-border bg-surface/80 p-2 backdrop-blur-sm', className)}
      dir="rtl"
    >
      <div className="flex items-stretch gap-2">
        {PRIMARY_ACTIONS.map((action) => {
          const Icon = action.icon;
          return (
            <button
              key={action.id}
              type="button"
              title={action.title ?? action.label}
              aria-label={action.label}
              onClick={() => onAction(action.id)}
              className={actionBtnClass}
            >
              <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
              <span className="truncate sm:hidden">{action.shortLabel ?? action.label}</span><span className="hidden truncate sm:inline">{action.label}</span>
            </button>
          );
        })}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="المزيد من الإجراءات"
              title="المزيد من الإجراءات"
              className={cn(actionBtnClass, 'flex-none px-3 text-muted-foreground')}
            >
              <MoreHorizontal className="h-4 w-4 shrink-0" aria-hidden />
              <span className="whitespace-nowrap">المزيد</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel className="text-xs text-muted-foreground">إجراءات مالية وتواصل</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {OVERFLOW_ACTIONS.map((action) => {
              const Icon = action.icon;
              return (
                <DropdownMenuItem
                  key={action.id}
                  title={action.title ?? action.label}
                  onSelect={() => onAction(action.id)}
                  className="min-h-11 gap-2"
                >
                  <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  {action.label}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
