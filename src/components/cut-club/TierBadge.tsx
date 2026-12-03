'use client';

import { Badge } from '@/components/ui/badge';

interface TierBadgeProps {
  tier: 'BRONZE' | 'SILVER' | 'GOLD' | 'VIP' | string;
  size?: 'sm' | 'md' | 'lg';
}

const tierConfig = {
  BRONZE: {
    bg: 'bg-brand-soft',
    text: 'text-brand',
    border: 'border-brand/30',
  },
  SILVER: {
    bg: 'bg-surface-muted',
    text: 'text-muted-foreground',
    border: 'border-border',
  },
  GOLD: {
    bg: 'bg-warning-soft',
    text: 'text-warning',
    border: 'border-warning/30',
  },
  VIP: {
    bg: 'bg-primary-soft',
    text: 'text-primary',
    border: 'border-primary/30',
  },
};

export default function TierBadge({ tier, size = 'md' }: TierBadgeProps) {
  const config = tierConfig[tier as keyof typeof tierConfig] || tierConfig.BRONZE;
  
  const sizeClasses = {
    sm: 'text-xs px-2 py-0.5',
    md: 'text-sm px-3 py-1',
    lg: 'text-base px-4 py-1.5',
  };

  return (
    <Badge
      className={`
        ${config.bg} ${config.text} ${config.border}
        border font-semibold ${sizeClasses[size]}
      `}
    >
      {tier}
    </Badge>
  );
}
