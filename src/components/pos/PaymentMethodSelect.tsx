'use client';

import { Banknote, Check, CreditCard, Wallet } from 'lucide-react';
import type { PaymentMethod } from '@/lib/types';

interface PaymentMethodSelectProps {
  methods: PaymentMethod[];
  selected: number | null;
  onSelect: (id: number) => void;
}

const ICONS: Record<string, React.ReactNode> = {
  'كاش': <Banknote className="w-4 h-4" />,
  'فيزا': <CreditCard className="w-4 h-4" />,
};

export default function PaymentMethodSelect({ methods, selected, onSelect }: PaymentMethodSelectProps) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-muted-foreground mb-2">طريقة الدفع</h3>
      <div className="flex flex-wrap gap-2" role="group" aria-label="طريقة الدفع">
        {methods.map((m) => {
          const isSelected = selected === m.ID;
          const icon = ICONS[m.Name] || <Wallet className="w-4 h-4" />;
          return (
            <button
              key={m.ID}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onSelect(m.ID)}
              className={`
                flex min-h-11 min-w-0 flex-wrap items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring
                ${isSelected
                  ? 'border-primary bg-primary-soft text-primary'
                  : 'border-border bg-card text-foreground hover:bg-surface-muted'
                }
              `}
            >
              {icon}
              <span className="break-words">{m.Name}</span>
              {isSelected && <Check className="size-4 shrink-0" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
