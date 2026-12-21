'use client';

import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Coins } from 'lucide-react';

// Stub page: no dead actions or placeholder KPI cards until the feature ships.
export default function TodayRevenuePage() {
  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto">
      <PageHeader title="إيرادات اليوم" description="الإيرادات غير المرتبطة بفواتير البيع المباشرة" />
      <EmptyState
        title="قريباً"
        description="هذه الصفحة مخصصة لإيرادات اليوم غير المرتبطة بفواتير البيع المباشرة. سيتم تفعيلها قريباً."
        icon={<Coins className="w-8 h-8 text-amber-500" />}
      />
    </div>
  );
}
