import { Suspense } from 'react';
import PageGuard from '@/components/guards/PageGuard';
import ReceiptAuditView from '@/components/treasury/ReceiptAuditView';

export default function Page() {
  return <PageGuard requiredPagePath="/treasury/daily">
    <Suspense fallback={<p role="status">جاري تجهيز مراجعة الوارد…</p>}><ReceiptAuditView /></Suspense>
  </PageGuard>;
}
