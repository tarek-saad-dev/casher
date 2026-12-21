import { Suspense } from 'react';
import PageGuard from '@/components/guards/PageGuard';
import DeductionOffsetReviewView from '@/components/treasury/DeductionOffsetReviewView';

export default function Page() {
  return <PageGuard requiredPagePath="/treasury/daily">
    <Suspense fallback={<p role="status">جاري تجهيز المراجعة…</p>}>
      <DeductionOffsetReviewView />
    </Suspense>
  </PageGuard>;
}
