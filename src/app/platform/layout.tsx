import Link from 'next/link';
import { redirect } from 'next/navigation';
import { NextResponse } from 'next/server';
import { requirePlatformOperator } from '@/lib/api-auth';

export const dynamic = 'force-dynamic';

/**
 * Operator console shell. Server-side gate uses the same rule as /api/admin/platform/**
 * (super_admin + platform-tenant membership); every API call re-checks it.
 */
export default async function PlatformLayout({ children }: { children: React.ReactNode }) {
  const auth = await requirePlatformOperator();
  if (auth instanceof NextResponse) {
    redirect(auth.status === 401 ? '/login' : '/403');
  }

  return (
    <div className="mx-auto w-full max-w-6xl p-4 md:p-6 space-y-4" dir="rtl">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div>
          <h1 className="text-xl font-bold">لوحة مشغل المنصة</h1>
          <p className="text-xs text-muted-foreground">DRVOERP — إدارة المنشآت والاشتراكات والتطبيقات</p>
        </div>
        <nav className="flex flex-wrap gap-2 text-sm">
          <Link href="/platform" className="rounded-lg border border-border px-3 py-1.5 max-md:inline-flex max-md:min-h-11 max-md:items-center hover:bg-muted">
            المنشآت
          </Link>
          <Link href="/platform/billing-requests" className="rounded-lg border border-border px-3 py-1.5 max-md:inline-flex max-md:min-h-11 max-md:items-center hover:bg-muted">
            طلبات الاشتراك
          </Link>
          <Link href="/platform/modular-quote-inquiries" className="rounded-lg border border-border px-3 py-1.5 max-md:inline-flex max-md:min-h-11 max-md:items-center hover:bg-muted">
            مراجعة طلبات التطبيقات
          </Link>
          <Link href="/platform/tariff-research" className="rounded-lg border border-border px-3 py-1.5 max-md:inline-flex max-md:min-h-11 max-md:items-center hover:bg-muted">
            بحث أسعار التطبيقات
          </Link>
          <Link href="/platform/authentication" className="rounded-lg border border-border px-3 py-1.5 max-md:inline-flex max-md:min-h-11 max-md:items-center hover:bg-muted">التحقق والأمان</Link>
          <Link href="/platform/onboarding-analytics" className="rounded-lg border border-border px-3 py-1.5 max-md:inline-flex max-md:min-h-11 max-md:items-center hover:bg-muted">تحليلات التسجيل</Link>
          <Link href="/platform/pricing" className="rounded-lg border border-border px-3 py-1.5 max-md:inline-flex max-md:min-h-11 max-md:items-center hover:bg-muted">
            الأسعار والباقات
          </Link>
          <Link
            href="/platform/tenants/new"
            className="rounded-lg bg-primary px-3 py-1.5 max-md:inline-flex max-md:min-h-11 max-md:items-center text-primary-foreground hover:opacity-90"
          >
            منشأة جديدة
          </Link>
        </nav>
      </header>
      {children}
    </div>
  );
}
