'use client';

import { TrendingUp, TrendingDown, Wallet, Banknote, Award, Activity } from 'lucide-react';
import KpiCard from '@/components/shared/KpiCard';
import { Skeleton } from '@/components/ui/skeleton';
import type { TreasurySummary } from '@/lib/types/treasury';

interface TreasuryKpiCardsProps {
  summary: TreasurySummary;
  loading?: boolean;
  internalTransferAmount?: number;
}

export default function TreasuryKpiCards({ summary, loading, internalTransferAmount }: TreasuryKpiCardsProps) {
  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('ar-EG-u-nu-latn', {
      style: 'decimal',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount) + ' ج.م';
  };

  const kpis = [
    { label: 'إجمالي الوارد', value: formatCurrency(summary.totalInflow), icon: TrendingUp, variant: 'success' as const },
    { label: 'إجمالي الصادر', value: formatCurrency(summary.totalOutflow), icon: TrendingDown, variant: 'danger' as const },
    // Secondary on mobile: صافي حركة الخزنة duplicates the total banner directly above this row.
    { label: 'صافي حركة الخزنة', value: formatCurrency(summary.grandNet), icon: Wallet, variant: summary.grandNet >= 0 ? 'success' as const : 'danger' as const, secondary: true },
    { label: 'صافي الحركة النقدية', value: formatCurrency(summary.cashNet), icon: Banknote, variant: summary.cashNet >= 0 ? 'warning' as const : 'danger' as const },
    { label: 'أعلى طريقة دفع', value: summary.topPaymentMethod || 'لا يوجد', icon: Award, variant: 'primary' as const, secondary: true },
    { label: 'عدد المعاملات', value: summary.transactionCount, icon: Activity, variant: 'default' as const, secondary: true },
  ];

  return (<>
    <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6" aria-busy={loading || undefined}>
      {loading
        ? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)
        : kpis.map(({ label, value, icon: Icon, variant, secondary }) => (
          <KpiCard key={label} title={label} value={value} icon={<Icon />} variant={variant} className={`[&_.num]:whitespace-normal [&_.num]:break-words [&_.num]:text-lg ${secondary ? 'hidden lg:block' : ''}`} />
        ))}
    </div>
    {!loading && internalTransferAmount !== undefined && <div className="rounded-xl border border-border bg-muted/30 p-3">
      <div className="flex flex-wrap justify-between gap-2 text-sm font-semibold">
        <span>تحويلات بين طرق الدفع (خارج الوارد والصادر)</span>
        <bdi>{formatCurrency(internalTransferAmount)}</bdi>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        مبلغ التحويلات معروض مرة واحدة. الحركتين لسه ظاهرين في سجل الخزنة ومطابقة طرق الدفع وقفل اليوم.
      </p>
    </div>}
  </>);
}
