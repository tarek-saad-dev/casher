'use client';

import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import { formatPartnersCurrency } from './partnersReportUtils';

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
          </tr></tfoot>
        </table>}
    </section>
  );
}
