'use client';

import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import { ArrowLeftRight } from 'lucide-react';

// Stub page: no dead actions or placeholder KPI cards until the feature ships.
export default function TreasuryMovementsPage() {
  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto">
      <PageHeader title="حركة الخزنة" description="عرض كل حركات الخزنة (داخل وخارج)" />
      <EmptyState
        title="قريباً"
        description="هذه الصفحة مخصصة لعرض كل حركات الخزنة. سيتم تفعيلها قريباً."
        icon={<ArrowLeftRight className="w-8 h-8 text-amber-500" />}
      />
    </div>
  );
}
