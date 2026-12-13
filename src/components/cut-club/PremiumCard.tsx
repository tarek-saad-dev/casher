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
        relative overflow-hidden rounded-xl border border-border 
        bg-card backdrop-blur-sm
        ${hover ? 'transition-all hover:border-border hover:shadow-lg ' : ''}
        ${noPadding ? '' : 'p-6'}
        ${className}
      `}
    >
      {children}
      <div className="pointer-events-none absolute -right-8 -top-8 h-32 w-32 rounded-full bg-brand-soft blur-3xl" />
    </div>
  );
}
