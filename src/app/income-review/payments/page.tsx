'use client';

import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import { ClipboardList } from 'lucide-react';

// Stub page: no dead actions or placeholder KPI cards until the feature ships.
export default function PaymentsPage() {
  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto">
      <PageHeader title="المدفوعات والتحصيلات" description="إدارة المدفوعات الجزئية والتحصيلات والتسويات" />
      <EmptyState
        title="قريباً"
        description="هذه الصفحة مخصصة لإدارة المدفوعات والتحصيلات. سيتم تفعيلها قريباً."
        icon={<ClipboardList className="w-8 h-8 text-amber-500" />}
      />
    </div>
  );
}
