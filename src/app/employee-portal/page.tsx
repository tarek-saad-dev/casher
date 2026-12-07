import EmployeePortalShell from '@/components/employee-portal/EmployeePortalShell';
import { redirect } from 'next/navigation';
import { getPool } from '@/lib/db';
import { getEmployeePortalIdentity } from '@/lib/employee-portal/auth';
import { getEmployeeLedgerEntries } from '@/lib/services/employeeLedgerService';
import { isEmployeeMonthCarryover } from '@/lib/hr/employeeMonthCarryover';
import { EMP_LEDGER_TARGET_CREDIT_REASONS } from '@/lib/types/employee-ledger';
import EmployeePortalLogin from './portal-login';
import EmployeeDailyChart from './EmployeeDailyChart';
import DailyEfficiency from './DailyEfficiency';
import { getPortalAttendance } from '@/lib/employee-portal/attendance';
import EnablePushNotifications from '@/components/employee-portal/EnablePushNotifications';

export const dynamic = 'force-dynamic';
const money = (value: number) => new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 }).format(value) + ' ج.م';

export default async function EmployeePortalPage({
  searchParams,
}: { searchParams: Promise<{ month?: string }> }) {
  const identity = await getEmployeePortalIdentity();
  if (!identity) return <EmployeePortalLogin />;
  if (identity.mustChangePassword) redirect('/employee-portal/change-password');

  const params = await searchParams;
  const requested = params.month;
  const cairoMonthParts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  const current = `${cairoMonthParts.find(p => p.type === 'year')?.value}-${cairoMonthParts.find(p => p.type === 'month')?.value}`;
  const month = requested && /^20\d\d-(0[1-9]|1[0-2])$/.test(requested) ? requested : current;
  const db = await getPool();
  const employee = await db.request().input('empId', identity.empId).input('tenantId', identity.tenantId).query(`
    SELECT EmpName, Job FROM dbo.TblEmp
    WHERE EmpID = @empId AND TenantId = @tenantId AND isActive = 1
  `);
  const profile = employee.recordset[0] as { EmpName: string; Job: string | null } | undefined;
  if (!profile) redirect('/employee-portal');
  const [loadedLedger, attendance] = await Promise.all([
    getEmployeeLedgerEntries({ tenantId: identity.tenantId, empId: identity.empId, month }).catch(() => {
      console.error('[employee-portal] ledger unavailable');
      return null;
    }),
    getPortalAttendance(identity.tenantId, identity.empId, month).catch(() => {
      console.error('[employee-portal] attendance unavailable');
      return null;
    }),
  ]);
  const ledger = loadedLedger && loadedLedger.filters?.empId === identity.empId && loadedLedger.filters?.month === month &&
    Array.isArray(loadedLedger.entries) && loadedLedger.entries.every(entry => entry.empId === identity.empId && Number.isFinite(entry.amount)) &&
    [loadedLedger.totalCredits, loadedLedger.totalDebits, loadedLedger.balance].every(Number.isFinite) ? loadedLedger : null;
  const sum = (reasons: readonly string[], direction: string) => (ledger?.entries ?? [])
    .filter(e => reasons.includes(e.entryReason) && e.entryDirection === direction)
    .reduce((total, e) => total + e.amount, 0);
  const salary = sum(['hourly_wage', 'monthly_salary'], 'credit');
  const bonuses = sum(EMP_LEDGER_TARGET_CREDIT_REASONS, 'credit');
  const revenueTips = sum(['tip', 'employee_funding'], 'credit');
  const advances = sum(['advance'], 'debit');
  const carried = (direction: 'credit' | 'debit') => (ledger?.entries ?? []).filter(e=>isEmployeeMonthCarryover(e)&&e.entryDirection===direction).reduce((n,e)=>n+e.amount,0);
  const carryIn=carried('credit'), carryOut=carried('debit');
  const deductions = sum(['deduction', 'settlement', 'adjustment'], 'debit') - carryOut;
  const payouts = sum(['payout'], 'debit');
  const repayments = sum(['advance_repayment'], 'credit');
  const periodLabel = new Intl.DateTimeFormat('ar-EG', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month + '-01T12:00:00Z'));
  const refreshHref = '/employee-portal?month=' + encodeURIComponent(month);
  return (
    <EmployeePortalShell>
        <header className="rounded-[24px] border border-border bg-card p-4 shadow-sm md:p-7">
          <div className="relative flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-warning">حسابك الشخصي</p>
              <h1 className="mt-1 text-2xl font-extrabold leading-tight text-foreground md:text-3xl">أهلاً، {profile.EmpName} <span aria-hidden="true" className="text-warning">✦</span></h1>
              <p className="mt-1 text-xs text-muted-foreground">{profile.Job || 'موظف'} · تابع مستحقاتك بكل وضوح</p>
            </div>
            <form className="flex w-full flex-wrap items-end gap-2 sm:w-auto" action="/employee-portal" method="get">
              <label htmlFor="month" className="w-full text-xs font-semibold text-muted-foreground">شهر الحساب</label>
              <input id="month" name="month" type="month" required defaultValue={month} className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-surface-muted px-3 py-2.5 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:flex-none"/>
              <button type="submit" className="min-h-11 rounded-xl bg-primary px-4 py-2.5 text-sm font-extrabold text-primary-foreground transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-ring">عرض</button>
            </form>
          </div>
        </header>
        <EnablePushNotifications />
        <section aria-label="ملخص مستحقات الشهر" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h2 className="text-lg font-bold text-foreground">حساب الشهر</h2><p className="text-sm text-muted-foreground">{periodLabel}{month === current ? ' · الشهر الحالي' : ''}</p></div>
            {month !== current && <a href="/employee-portal" className="inline-flex min-h-11 items-center rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-ring">الشهر الحالي</a>}
          </div>
          {!ledger ? (
            <div role="alert" className="space-y-3 rounded-2xl border border-destructive/30 bg-destructive-soft p-4">
              <p className="font-semibold text-destructive">تعذر تحميل حساب الشهر.</p>
              <p className="text-sm text-foreground">الأرصدة غير متاحة الآن؛ لا يعني ذلك أن رصيدك صفر.</p>
              <a href={refreshHref} className="inline-flex min-h-11 items-center rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-ring">إعادة تحميل الحساب</a>
            </div>
          ) : (
            <>
              <div className="rounded-3xl border border-border bg-card p-5 md:p-7">
                <p className="text-sm font-semibold text-muted-foreground">رصيد دفتر الموظف لهذا الشهر</p>
                <p className="mt-2 break-words text-3xl font-extrabold tabular-nums text-foreground md:text-5xl" dir="auto">{money(ledger.balance)}</p>
                <p className="mt-2 text-sm font-semibold text-foreground">
                  {ledger.balance > 0 ? 'رصيد لصالحك خلال الشهر' : ledger.balance < 0 ? 'رصيد مدين خلال الشهر' : 'رصيد الشهر صفر'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">القيود المسجلة لشهر الحساب فقط، وليس إجمالي المديونية عبر كل الشهور أو تأكيدًا لصرف الراتب.</p>
                <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-4">
                  <div className="min-w-0"><dt className="text-sm text-muted-foreground">إجمالي القيود الدائنة</dt><dd className="mt-1 break-words text-lg font-bold tabular-nums text-success">{money(ledger.totalCredits)}</dd></div>
                  <div className="min-w-0"><dt className="text-sm text-muted-foreground">إجمالي القيود المدينة</dt><dd className="mt-1 break-words text-lg font-bold tabular-nums text-destructive">{money(ledger.totalDebits)}</dd></div>
                </dl>
              </div>
              {ledger.entries.length === 0 && <p role="status" className="rounded-xl border border-border bg-card p-3 text-sm text-muted-foreground">لا توجد قيود مسجلة لشهر الحساب المحدد.</p>}
              <h3 className="text-base font-bold text-foreground">تفاصيل القيود حسب النوع</h3>
              <dl className="grid grid-cols-2 gap-2 md:grid-cols-3 md:gap-3">
                {([
                  ['مستحقات الراتب', salary], ['العمولات والمكافآت', bonuses],
                  ['التمويل والـTips', revenueTips], ['السلف', advances],
                  ['الخصومات والتسويات المدينة', deductions], ['قيود الصرف', payouts],
                  ['رد السلفة', repayments],
                  ...(carryIn > 0 || carryOut > 0 ? [['رصيد مرحّل وارد', carryIn], ['رصيد مرحّل صادر', carryOut]] : []),
                ] as Array<[string, number]>).map(([label, value]) => (
                  <div key={label} className="min-w-0 rounded-2xl border border-border bg-card p-3 md:p-5">
                    <dt className="text-xs leading-5 text-muted-foreground md:text-sm">{label}</dt>
                    <dd className="mt-2 break-words text-lg font-bold tabular-nums text-foreground" dir="auto">{money(value)}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-muted-foreground">هذه تفاصيل أنواع مختارة من القيود؛ الإجماليات بالأعلى تشمل كل القيود المسجلة. قد تُسجل تسوية المستحقات ضمن السلف وفق قواعد الدفتر.</p>
            </>
          )}
        </section>
        {attendance === null && (
          <div role="alert" className="space-y-2 rounded-2xl border border-warning/30 bg-warning-soft p-4 text-foreground">
            <p className="font-semibold">بيانات الحضور غير متاحة الآن.</p>
            <p className="text-sm">تعذر التحقق من أيام الحضور وساعات العمل. لن تظهر مؤشرات اليوميات إلى أن تتوفر البيانات.</p>
            <a href={refreshHref} className="inline-flex min-h-11 items-center rounded-lg border border-border bg-card px-3 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring">إعادة تحميل الحضور</a>
          </div>
        )}
        {ledger && attendance !== null && <>
          <p className="text-xs text-muted-foreground">التفاصيل اليومية تعرض القيود حسب تاريخ الحركة داخل الشهر، وقد تختلف عن إجمالي قيود شهر الحساب.</p>
          <EmployeeDailyChart entries={ledger.entries} month={month} attendance={attendance} />
          <DailyEfficiency key={month} month={month} today={new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())} entries={ledger.entries} attendance={attendance} />
        </>}
    </EmployeePortalShell>
  );
}
