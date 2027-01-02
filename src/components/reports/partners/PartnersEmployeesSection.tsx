'use client';

import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import { formatPartnersCurrency, partnersEmployeePaidTotal } from './partnersReportUtils';

interface PartnersEmployeesSectionProps {
  rows: PartnersMonthlyReportResponse['employeeSummary'];
  totals: PartnersMonthlyReportResponse['employeeSummaryTotals'];
  loading: boolean;
  showSalaryBreakdown?: boolean;
}

export default function PartnersEmployeesSection({ rows, totals, loading }: PartnersEmployeesSectionProps) {
  const historical = totals.historicalTotalSalaryAndTarget !== undefined;
  const label = historical ? 'راتب + تارجت' : 'صافي المستحق';
  const net = (amount: number | null | undefined) => amount == null ? 'يحتاج مراجعة' : formatPartnersCurrency(amount);
  const bridge = historical ? null : partnersPaidBridge(totals);
  return (
    <section className="w-full min-w-0 rounded-xl border border-border bg-card p-4 md:p-6 print:break-inside-avoid">
      <h2 className="text-base font-bold md:text-lg">الموظفون</h2>
      <p className="mb-3 text-xs text-muted-foreground">
        {historical ? 'عرض تاريخي بنفس أساس التقرير القديم: الراتب + التارجت، وليس صافي الخصومات أو مبلغ الصرف. لا يغيّر توزيع الأرباح.' : 'صافي المستحق حسب أرقام التقرير، مش مبلغ اتدفع. المبلغ للعرض فقط وما بيغيّرش توزيع الأرباح.'}
      </p>
      {loading && !rows.length ? <p role="status" className="py-3 text-sm">جاري تحميل المستحقات…</p>
        : !rows.length ? <p className="py-3 text-sm">لا توجد بيانات موظفين في الشهر المحدد</p>
        : <table className="w-full table-fixed text-sm">
          <thead><tr className="border-b border-border">
            <th scope="col" className="py-2 text-right">الموظف</th>
            <th scope="col" className="py-2 text-left">{label}</th>
          </tr></thead>
          <tbody>{rows.map(row => <tr className="border-b border-border" key={row.employeeId}>
            <th scope="row" className="break-words py-2 text-right font-medium">{row.employeeName}</th>
            <td className="py-2 text-left text-warning"><bdi>{net(historical ? row.historicalSalaryAndTarget : row.entitlement?.net)}</bdi></td>
          </tr>)}</tbody>
          <tfoot><tr className="font-semibold">
            <th scope="row" className="py-2 text-right">إجمالي {label}</th>
            <td className="py-2 text-left"><bdi>{net(historical ? totals.historicalTotalSalaryAndTarget : totals.totalNetEntitlement)}</bdi></td>
          </tr>
          {bridge ? <>
            {bridge.deductions !== 0 ? <tr className="text-muted-foreground">
              <th scope="row" className="py-1.5 text-right font-normal">+ خصومات الموظفين في الشهر</th>
              <td className="py-1.5 text-left"><bdi>{formatPartnersCurrency(bridge.deductions)}</bdi></td>
            </tr> : null}
            {bridge.advanceExcess !== 0 ? <tr className="text-muted-foreground">
              <th scope="row" className="py-1.5 text-right font-normal">+ سلف أكتر من مستحق الموظف في الفرع</th>
              <td className="py-1.5 text-left"><bdi>{formatPartnersCurrency(bridge.advanceExcess)}</bdi></td>
            </tr> : null}
            <tr className="border-t border-border font-semibold">
              <th scope="row" className="py-2 text-right">= الرواتب والسلف المحسوبة على الشركاء</th>
              <td className="py-2 text-left text-warning"><bdi>{formatPartnersCurrency(bridge.paid)}</bdi></td>
            </tr>
          </> : null}
          </tfoot>
        </table>}
    </section>
  );
}

/** Links the table's net total to the «الرواتب والسلف المدفوعة» card (same numbers, no new math). */
export function partnersPaidBridge(totals: PartnersMonthlyReportResponse['employeeSummaryTotals']) {
  if (totals.totalNetEntitlement == null || totals.totalSalaryAndTarget == null) return null;
  const round = (n: number) => Math.round(n * 100) / 100;
  const paid = partnersEmployeePaidTotal(totals);
  const deductions = round(totals.totalSalaryAndTarget - totals.totalNetEntitlement);
  const advanceExcess = round(totals.totalAdvanceExcess ?? 0);
  if (round(totals.totalNetEntitlement + deductions + advanceExcess) !== round(paid)) return null;
  if (deductions === 0 && advanceExcess === 0) return null;
  return { deductions, advanceExcess, paid };
}
