'use client';

import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import { PieChart } from 'lucide-react';

// Stub page: no dead actions or placeholder KPI cards until the feature ships.
export default function ExpensesReportPage() {
  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto">
      <PageHeader title="تقرير المصروفات" description="تقرير شامل للمصروفات مع تحليلات وإحصائيات" />
      <EmptyState
        title="قريباً"
        description="هذه الصفحة مخصصة لتقرير المصروفات الشامل. سيتم تفعيلها قريباً."
        icon={<PieChart className="w-8 h-8 text-amber-500" />}
      />
    </div>
  );
}
