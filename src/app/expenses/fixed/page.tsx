'use client';

import PageHeader from '@/components/shared/PageHeader';
import EmptyState from '@/components/shared/EmptyState';
import { FileMinus } from 'lucide-react';

// Stub page: no dead actions or placeholder KPI cards until the feature ships.
export default function FixedExpensesPage() {
  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto">
      <PageHeader title="المصروفات الثابتة" description="إدارة المصروفات الدورية مثل الإيجار والكهرباء والإنترنت" />
      <EmptyState
        title="قريباً"
        description="هذه الصفحة مخصصة لإدارة المصروفات الثابتة والدورية. سيتم تفعيلها قريباً."
        icon={<FileMinus className="w-8 h-8 text-amber-500" />}
      />
    </div>
  );
}
