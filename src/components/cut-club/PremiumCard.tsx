'use client';

import { ReactNode } from 'react';

interface PremiumCardProps {
  children: ReactNode;
  className?: string;
  noPadding?: boolean;
  hover?: boolean;
}

export default function PremiumCard({
  children,
  className = '',
  noPadding = false,
  hover = false,
}: PremiumCardProps) {
  return (
    <div
      className={`
        relative overflow-hidden rounded-xl border border-border/50 
        bg-gradient-to-br from-card/90 to-card/50 backdrop-blur-sm
        ${hover ? 'transition-all hover:border-border hover:shadow-lg hover:shadow-warning/5' : ''}
        ${noPadding ? '' : 'p-4 sm:p-6'}
        ${className}
      `}
    >
      {children}
      <div className="pointer-events-none absolute -right-8 -top-8 h-32 w-32 rounded-full bg-gradient-to-br from-warning/3 to-transparent blur-3xl" />
    </div>
  );
}
