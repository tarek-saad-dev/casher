'use client';

import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import { BarChart3 } from 'lucide-react';

// Stub page: no dead actions or placeholder KPI cards until the feature ships.
export default function TreasurySummaryPage() {
  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto">
      <PageHeader title="ملخص حسب الدفع" description="تلخيص حركات الخزنة حسب طرق الدفع" />
      <EmptyState
        title="قريباً"
        description="هذه الصفحة مخصصة لتلخيص حركات الخزنة حسب طرق الدفع. سيتم تفعيلها قريباً."
        icon={<BarChart3 className="w-8 h-8 text-amber-500" />}
      />
    </div>
  );
}
