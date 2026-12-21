'use client';

import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Clock } from 'lucide-react';

// Stub page: no dead actions or placeholder KPI cards until the feature ships.
export default function ShiftClosePage() {
  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto">
      <PageHeader title="تقفيل الوردية" description="تقفيل الوردية الحالية ومراجعة المبيعات" />
      <EmptyState
        title="قريباً"
        description="هذه الصفحة مخصصة لتقفيل الورديات. سيتم تفعيلها قريباً."
        icon={<Clock className="w-8 h-8 text-amber-500" />}
      />
    </div>
  );
}
