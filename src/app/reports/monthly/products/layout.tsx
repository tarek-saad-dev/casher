import PageGuard from '@/components/guards/PageGuard';

export default function ProductsReportLayout({ children }: { children: React.ReactNode }) {
  return <PageGuard requiredPagePath="/reports/monthly">{children}</PageGuard>;
}
