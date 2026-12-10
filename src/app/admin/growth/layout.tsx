import type { Metadata } from 'next';
import PageGuard from '@/components/guards/PageGuard';
export const metadata: Metadata = { title: 'Growth Intelligence', robots: { index: false, follow: false } };
export default function GrowthLayout({ children }: { children: React.ReactNode }) {
  return <PageGuard requiredPagePath="/admin/growth">{children}</PageGuard>;
}
