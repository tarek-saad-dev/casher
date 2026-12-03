'use client';

import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import { formatPartnersCurrency } from './partnersReportUtils';

interface FinancialEquationSectionProps {
  summary: PartnersMonthlyReportResponse['summary'];
}

export default function FinancialEquationSection({ summary }: FinancialEquationSectionProps) {
  const netClass =
    summary.operatingNet > 0 ? 'text-success' :
    summary.operatingNet < 0 ? 'text-destructive' :
    'text-foreground';

  return (
    <section className="bg-surface-muted border border-border rounded-xl p-6 print:break-inside-avoid print:bg-white print:border-zinc-300">
      <h2 className="text-lg font-bold text-foreground mb-6 print:text-black">المعادلة المالية الشهرية</h2>

      <div className="max-w-xl mx-auto space-y-4 font-mono text-sm">
        <div className="flex items-center justify-between gap-4 border-b border-border pb-3 print:border-zinc-300">
          <span className="text-foreground print:text-black">إجمالي الإيرادات</span>
          <span className="text-success font-bold print:text-black">
            {formatPartnersCurrency(summary.totalRevenue)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-4 border-b border-border pb-3 print:border-zinc-300">
          <span className="text-foreground print:text-black">− الرواتب والسلف المدفوعة</span>
          <span className="text-warning font-bold print:text-black">
            {formatPartnersCurrency(summary.totalEmployeeAdvances)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-4 border-b border-border pb-3 print:border-zinc-300">
          <span className="text-foreground print:text-black">− مصروفات التشغيل الأخرى</span>
          <span className="text-destructive font-bold print:text-black">
            {formatPartnersCurrency(summary.operatingExpenses)}
          </span>
        </div>

        <p className="text-xs text-muted-foreground print:text-zinc-600">
          {summary.operatingNetExplanation}
        </p>

        <div className="flex items-center justify-between gap-4 pt-2">
          <span className="text-foreground font-bold text-base print:text-black">= صافي التشغيل</span>
          <span className={`text-2xl font-bold ${netClass} print:text-black`}>
            {formatPartnersCurrency(summary.operatingNet)}
          </span>
        </div>
      </div>
    </section>
  );
}
