'use client';

import { Badge } from '@/components/ui/badge';

interface TierBadgeProps {
  tier: 'BRONZE' | 'SILVER' | 'GOLD' | 'VIP' | string;
  size?: 'sm' | 'md' | 'lg';
}

const tierConfig = {
  // Medal tiers on semantic tokens (auto dark; text-on-soft >= 4.5:1).
  BRONZE: {
    bg: 'bg-warning-soft',
    text: 'text-warning',
    border: 'border-warning/30',
    glow: 'shadow-warning/20',
  },
  SILVER: {
    bg: 'bg-muted',
    text: 'text-muted-foreground',
    border: 'border-border',
    glow: 'shadow-foreground/10',
  },
  GOLD: {
    bg: 'bg-chart-3/20',
    text: 'text-warning',
    border: 'border-chart-3/40',
    glow: 'shadow-chart-3/20',
  },
  VIP: {
    bg: 'bg-brand-soft',
    text: 'text-brand',
    border: 'border-brand/30',
    glow: 'shadow-brand/20',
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
        ${config.bg} ${config.text} ${config.border} ${config.glow}
        border font-semibold ${sizeClasses[size]}
        shadow-lg
      `}
    >
      {tier}
    </Badge>
  );
}
