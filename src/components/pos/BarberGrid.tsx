'use client';

import type { Barber } from '@/lib/types';
import { resolvePosBarberImageUrl } from '@/lib/barberImages';

interface BarberGridProps {
  barbers: Barber[];
  selected: Barber | null;
  onSelect: (barber: Barber) => void;
}

const BARBER_AVATAR_CLASS = 'bg-brand-soft text-brand border border-border';

export default function BarberGrid({ barbers, selected, onSelect }: BarberGridProps) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-muted-foreground mb-2">الحلاق</h3>
      <div className="grid grid-cols-4 gap-2">
        {barbers.map((b) => {
          const isSelected = selected?.EmpID === b.EmpID;
          const imageSrc = resolvePosBarberImageUrl(b.ImageUrl, b.EmpName);
          const initials = b.EmpName.split(' ').map((n) => n[0]).join('').slice(0, 2);
          return (
            <button
              key={b.EmpID}
              onClick={() => onSelect(b)}
              className={`
                flex flex-col items-center gap-1.5 p-3 rounded-lg border transition-all
                ${isSelected
                  ? 'border-primary bg-primary-soft ring-2 ring-primary/40'
                  : 'border-border bg-card text-foreground hover:border-primary/40 hover:bg-surface-muted'
                }
              `}
            >
              <div className={`
                flex items-center justify-center w-10 h-10 rounded-full overflow-hidden
                ${isSelected ? 'bg-primary text-primary-foreground' : BARBER_AVATAR_CLASS}
              `}>
                {imageSrc ? (
                  <img src={imageSrc} alt={b.EmpName} className="h-full w-full object-cover" />
                ) : (
                  <span className="text-xs font-bold">{initials}</span>
                )}
              </div>
              <span className={`text-xs font-medium ${isSelected ? 'text-foreground font-semibold' : 'text-foreground'}`}>
                {b.EmpName}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
