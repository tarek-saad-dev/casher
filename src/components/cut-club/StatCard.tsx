'use client';

import { LucideIcon } from 'lucide-react';

interface StatCardProps {
  title: string;
  value: string | number;
  icon: LucideIcon;
  trend?: {
    value: string;
    isPositive: boolean;
  };
  className?: string;
  iconColor?: string;
  iconBgColor?: string;
}

export default function StatCard({
  title,
  value,
  icon: Icon,
  trend,
  className = '',
  iconColor = 'text-warning',
  iconBgColor = 'bg-warning/10',
}: StatCardProps) {
  return (
    <div
      className={`relative overflow-hidden rounded-xl border border-border/50 bg-gradient-to-br from-card/90 to-card/50 p-4 sm:p-6 backdrop-blur-sm transition-all hover:border-border hover:shadow-lg hover:shadow-warning/5 ${className}`}
    >
      <div className="flex items-start justify-between">
        <div className="flex-1">
          <p className="text-sm font-medium text-muted-foreground">{title}</p>
          <p className="mt-2 text-3xl font-bold text-foreground">{value}</p>
          {trend && (
            <div className="mt-2 flex items-center gap-1">
              <span
                className={`text-xs font-semibold ${trend.isPositive ? 'text-success' : 'text-destructive'
                  }`}
              >
                {trend.isPositive ? '↑' : '↓'} {trend.value}
              </span>
              <span className="text-xs text-muted-foreground">vs last month</span>
            </div>
          )}
        </div>
        <div
          className={`flex h-12 w-12 items-center justify-center rounded-lg ${iconBgColor} border border-border/50`}
        >
          <Icon className={`h-6 w-6 ${iconColor}`} />
        </div>
      </div>
      <div className="absolute -right-4 -top-4 h-24 w-24 rounded-full bg-gradient-to-br from-warning/5 to-transparent blur-2xl" />
    </div>
  );
}
