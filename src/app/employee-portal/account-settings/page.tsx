import { redirect } from 'next/navigation';
import { getEmployeePortalIdentity } from '@/lib/employee-portal/auth';
import EmployeePortalShell from '@/components/employee-portal/EmployeePortalShell';
import UsernameForm from './username-form';

export const dynamic = 'force-dynamic';

export default async function AccountSettingsPage() {
  const identity = await getEmployeePortalIdentity();
  if (!identity) redirect('/employee-portal');
  if (identity.mustChangePassword) redirect('/employee-portal/change-password');
  if (!identity.loginName) redirect('/employee-portal');

  return (
    <EmployeePortalShell>
      <div className="mx-auto max-w-2xl space-y-5">
        <header className="rounded-[24px] border border-warning/20 bg-gradient-to-bl from-warning-soft via-card to-background p-5 md:p-7">
          <p className="text-xs font-bold text-warning">حسابك الشخصي</p>
          <h1 className="mt-2 text-2xl font-extrabold">الإعدادات</h1>
          <p className="mt-2 text-sm text-muted-foreground">تحكم في بيانات الدخول والأمان لحسابك في CUT STAFF</p>
        </header>
        <UsernameForm currentUsername={identity.loginName} />
        <section className="space-y-3 rounded-2xl border border-border bg-card p-5">
          <h2 className="text-lg font-bold">كلمة المرور</h2>
          <p className="text-sm leading-6 text-muted-foreground">تقدر تغيّر كلمة المرور في أي وقت، بعد التأكد من كلمة المرور الحالية.</p>
          <a
            href="/employee-portal/change-password"
            className="inline-flex min-h-11 items-center rounded-xl border border-warning/25 bg-warning-soft px-5 py-3 text-sm font-bold text-warning transition-colors hover:bg-warning/20 focus-visible:outline-2 focus-visible:outline-ring"
          >
            تغيير كلمة المرور
          </a>
        </section>
      </div>
    </EmployeePortalShell>
  );
}
