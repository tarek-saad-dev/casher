import { Suspense } from 'react';
import PageGuard from '@/components/guards/PageGuard';
import TreasuryInvoiceReconciliationView from '@/components/treasury/TreasuryInvoiceReconciliationView';

export default function Page() {
  return (
    <PageGuard requiredPagePath="/treasury/daily">
      <Suspense fallback={<p role="status">جاري تجهيز مطابقة الفواتير…</p>}>
        <TreasuryInvoiceReconciliationView />
      </Suspense>
    </PageGuard>
  );
}
