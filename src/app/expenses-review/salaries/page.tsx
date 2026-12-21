'use client';

import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Banknote } from 'lucide-react';

// Stub page: no dead actions or placeholder KPI cards until the feature ships.
export default function SalariesReportPage() {
  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto">
      <PageHeader title="تقرير المرتبات" description="تقرير شامل لرواتب العاملين والمستحقات" />
      <EmptyState
        title="قريباً"
        description="هذه الصفحة مخصصة لتقرير المرتبات. سيتم تفعيلها قريباً."
        icon={<Banknote className="w-8 h-8 text-amber-500" />}
      />
    </div>
  );
}
