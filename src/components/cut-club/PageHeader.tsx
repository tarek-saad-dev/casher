'use client';

import { LucideIcon } from 'lucide-react';
import { ReactNode } from 'react';

interface PageHeaderProps {
  icon: LucideIcon;
  title: string;
  description: string;
  actions?: ReactNode;
  gradient?: string;
}

export default function PageHeader({
  icon: Icon,
  title,
  description,
  actions,
  gradient = 'from-warning/20 to-warning/10',
}: PageHeaderProps) {
  return (
    <div className="border-b border-border force-dark bg-background/80 backdrop-blur sticky top-0 z-10">
      <div className="px-3 sm:px-6 py-4 sm:py-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div
              className={`flex h-11 w-11 shrink-0 sm:h-14 sm:w-14 items-center justify-center rounded-xl bg-gradient-to-br ${gradient} border border-warning/30`}
            >
              <Icon className="h-7 w-7 text-warning" />
            </div>
            <div className="min-w-0">
              <h1 className="text-2xl font-bold text-foreground">{title}</h1>
              <p className="text-sm text-muted-foreground mt-1">{description}</p>
            </div>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      </div>
    </div>
  );
}
