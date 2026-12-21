'use client';

import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import { Wallet } from 'lucide-react';

// Stub page: no dead actions or placeholder KPI cards until the feature ships.
export default function AdvancesPage() {
  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto">
      <PageHeader title="السلف والخصومات" description="إدارة سلف وخصومات الموظفين" />
      <EmptyState
        title="قريباً"
        description="هذه الصفحة مخصصة لإدارة السلف والخصومات. سيتم تفعيلها قريباً."
        icon={<Wallet className="w-8 h-8 text-amber-500" />}
      />
    </div>
  );
}
