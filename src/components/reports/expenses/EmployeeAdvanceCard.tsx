'use client';

import type { EmployeeAdvanceData } from '@/lib/types';
import { TrendingUp, TrendingDown, AlertTriangle, CheckCircle, Clock, ArrowUpRight, ArrowDownRight, Eye, EyeOff } from 'lucide-react';
import {
  formatCurrencyByScript,
  formatDateByScript,
  formatNumberByScript,
  formatPercentByScript,
  type NumberScript,
} from '@/lib/formatArabicNumbers';

interface EmployeeAdvanceCardProps {
  data: EmployeeAdvanceData;
  isVisible: boolean;
  onToggleVisibility: () => void;
  numberScript: NumberScript;
}

export default function EmployeeAdvanceCard({
  data,
  isVisible,
  onToggleVisibility,
  numberScript,
}: EmployeeAdvanceCardProps) {
  const formatCurrency = (amount: number) => {
    if (!isVisible) return '****';
    return formatCurrencyByScript(amount, numberScript, 2, 2);
  };

  const formatCount = (count: number) =>
    isVisible ? formatNumberByScript(count, numberScript) : '**';
  const formatPercentage = (percentage: number) =>
    isVisible ? formatPercentByScript(percentage, numberScript) : '**%';

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return '—';
    return formatDateByScript(dateStr, numberScript, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  const getRiskIcon = () => {
    switch (data.RiskStatus.level) {
      case 'critical':
        return <AlertTriangle className="h-3.5 w-3.5" />;
      case 'high':
        return <TrendingDown className="h-3.5 w-3.5" />;
      case 'watch':
        return <Clock className="h-3.5 w-3.5" />;
      case 'safe':
        return <CheckCircle className="h-3.5 w-3.5" />;
    }
  };

  const getProgressBarColor = () => {
    switch (data.RiskStatus.level) {
      case 'critical':
        return 'bg-gradient-to-r from-destructive to-destructive/80';
      case 'high':
        return 'bg-gradient-to-r from-chart-3 to-warning';
      case 'watch':
        return 'bg-gradient-to-r from-warning/70 to-warning/50';
      case 'safe':
        return 'bg-gradient-to-r from-success/70 to-success/50';
    }
  };

  const getRiskBadgeStyles = () => {
    switch (data.RiskStatus.level) {
      case 'critical':
        return 'bg-destructive text-destructive-foreground border-destructive';
      case 'high':
        return 'bg-destructive-soft text-destructive border-destructive/20';
      case 'watch':
        return 'bg-warning-soft text-warning border-warning/20';
      case 'safe':
        return 'bg-success-soft text-success border-success/20';
    }
  };

  const progressWidth = Math.min(data.AdvancePercentage, 100);

  return (
    <div className="group relative bg-gradient-to-br from-card to-muted backdrop-blur-sm border border-border rounded-2xl p-5 hover:border-muted-foreground/50 hover:shadow-xl hover:shadow-black/20 transition-all duration-300">
      {/* Subtle top accent line */}
      <div className={`absolute top-0 left-0 right-0 h-0.5 rounded-t-2xl ${getProgressBarColor()}`} />
      
      {/* Header: Employee Name & Risk Badge */}
      <div className="flex items-start justify-between mb-5">
        <div>
          <h4 className="text-xl font-bold text-foreground mb-1 tracking-tight">{data.EmpName}</h4>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{formatCount(data.AdvanceCount)} سلفة</span>
            <span>•</span>
            <span>{formatCount(data.SalesCount)} إيراد</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {/* Visibility Toggle Button */}
          <button
            onClick={onToggleVisibility}
            className={`flex items-center gap-1 px-2 py-1 rounded-full border text-xs font-medium transition-colors ${
              isVisible 
                ? 'bg-muted text-foreground border-border hover:bg-muted' 
                : 'bg-warning-soft text-warning border-warning/30 hover:bg-warning/10'
            }`}
            title={isVisible ? 'إخفاء الأرقام' : 'إظهار الأرقام'}
          >
            {isVisible ? (
              <>
                <EyeOff className="h-3 w-3" />
                <span>إخفاء</span>
              </>
            ) : (
              <>
                <Eye className="h-3 w-3" />
                <span>إظهار</span>
              </>
            )}
          </button>
          <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium ${getRiskBadgeStyles()}`}>
            {getRiskIcon()}
            <span>{data.RiskStatus.label}</span>
          </div>
        </div>
      </div>

      {/* Financial Metrics Grid */}
      <div className="grid grid-cols-2 gap-3 mb-4">
        {/* Revenue */}
        <div className="bg-success-soft border border-success/10 rounded-xl p-3">
          <div className="flex items-center gap-1.5 mb-1.5">
            <ArrowUpRight className="h-3.5 w-3.5 text-success" />
            <span className="text-xs text-muted-foreground font-medium">الإيرادات</span>
          </div>
          <div className="text-lg font-bold text-success tracking-tight">
            {formatCurrency(data.TotalRevenue)}
          </div>
        </div>

        {/* Advances */}
        <div className="bg-destructive-soft border border-destructive/10 rounded-xl p-3">
          <div className="flex items-center gap-1.5 mb-1.5">
            <ArrowDownRight className="h-3.5 w-3.5 text-destructive" />
            <span className="text-xs text-muted-foreground font-medium">السلف</span>
          </div>
          <div className="text-lg font-bold text-destructive tracking-tight">
            {formatCurrency(data.TotalAdvances)}
          </div>
        </div>
      </div>

      {/* Remaining Balance - Prominent */}
      <div className="bg-muted border border-border rounded-xl p-4 mb-4">
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs text-muted-foreground font-medium">الصافي</span>
          {data.Remaining >= 0 ? (
            <span className="text-xs text-success font-medium">فائض</span>
          ) : (
            <span className="text-xs text-destructive font-medium">عجز</span>
          )}
        </div>
        <div className={`text-2xl font-bold tracking-tight ${data.Remaining >= 0 ? 'text-success' : 'text-destructive'}`}>
          {formatCurrency(Math.abs(data.Remaining))}
        </div>
      </div>

      {/* Progress Bar - Refined */}
      <div className="mb-4">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs text-muted-foreground font-medium">نسبة السلف</span>
          <span className="text-sm font-bold text-foreground">
            {formatPercentage(data.AdvancePercentage)}
          </span>
        </div>
        <div className="relative w-full bg-muted rounded-full h-2 overflow-hidden">
          <div
            className={`h-full ${getProgressBarColor()} transition-all duration-500 ease-out`}
            style={{ width: `${progressWidth}%` }}
          />
          {data.AdvancePercentage > 100 && (
            <div className="absolute inset-0 flex items-center justify-center">
              <span className="text-[10px] font-bold text-destructive-foreground">تجاوز الحد</span>
            </div>
          )}
        </div>
      </div>

      {/* Footer Info */}
      <div className="flex items-center justify-between pt-3 border-t border-border">
        {data.LatestAdvanceDate ? (
          <div className="text-[11px] text-muted-foreground">
            آخر سلفة: <span className="text-muted-foreground">{formatDate(data.LatestAdvanceDate)}</span>
          </div>
        ) : (
          <div className="text-[11px] text-muted-foreground">لا توجد سلف</div>
        )}
        <div className={`text-[10px] px-2 py-0.5 rounded-full ${getRiskBadgeStyles()}`}>
          {data.RiskStatus.description}
        </div>
      </div>
    </div>
  );
}
