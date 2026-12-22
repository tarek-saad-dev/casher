'use client';

import type { DailyTrend } from '@/lib/types';
import { AlertCircle } from 'lucide-react';
import {
  formatExpenseCurrency0,
  formatExpenseDate,
  formatExpenseNumber,
} from './expenseFormat';

interface ExpenseDailyTrendProps {
  dailyTrend: DailyTrend[];
  highestDay: { invDate: string; Amount: number } | null;
  loading: boolean;
}

export default function ExpenseDailyTrend({
  dailyTrend,
  highestDay,
  loading,
}: ExpenseDailyTrendProps) {
  const formatCurrency = formatExpenseCurrency0;

  if (loading) {
    return (
      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
        <h3 className="text-lg font-semibold mb-4">الاتجاه اليومي</h3>
        <div className="space-y-2">
          {[...Array(10)].map((_, i) => (
            <div key={i} className="h-8 bg-muted rounded animate-pulse"></div>
          ))}
        </div>
      </div>
    );
  }

  if (dailyTrend.length === 0) {
    return (
      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
        <h3 className="text-lg font-semibold mb-4">الاتجاه اليومي</h3>
        <div className="text-center py-8 text-muted-foreground">
          لا توجد بيانات للعرض
        </div>
      </div>
    );
  }

  const maxAmount = Math.max(...dailyTrend.map((d) => d.Amount));

  return (
    <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
      <h3 className="text-lg font-semibold mb-4">الاتجاه اليومي</h3>
      
      {/* Mobile rows */}
      <ul className="max-h-96 divide-y divide-border overflow-y-auto md:hidden">
        {dailyTrend.map((day) => {
          const isHighest = highestDay?.invDate === day.invDate;
          const barWidth = maxAmount > 0 ? (day.Amount / maxAmount) * 100 : 0;
          const hasData = day.Amount > 0;
          return (
            <li key={day.invDate} className={`py-2.5 ${isHighest ? 'bg-warning-soft -mx-3 px-3' : ''}`}>
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1.5 text-sm whitespace-nowrap" dir="ltr">
                  {formatExpenseDate(day.invDate)}
                  {isHighest && <AlertCircle className="h-4 w-4 text-warning" />}
                </span>
                <span className={`text-sm font-medium whitespace-nowrap ${hasData ? 'text-destructive' : 'text-muted-foreground'}`} dir="ltr">
                  {hasData ? formatCurrency(day.Amount) : '—'}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                  {hasData && (
                    <div className="h-full bg-destructive transition-all duration-300" style={{ width: `${barWidth}%` }} />
                  )}
                </div>
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  {hasData ? `${formatExpenseNumber(day.Count)} معاملة` : 'لا مصروفات'}
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="hidden overflow-x-auto max-h-96 overflow-y-auto md:block">
        <table className="w-full">
          <thead className="sticky top-0 bg-card">
            <tr className="border-b border-border">
              <th className="text-right py-2 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">التاريخ</th>
              <th className="text-right py-2 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">المبلغ</th>
              <th className="text-right py-2 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">العدد</th>
              <th className="text-right py-2 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">الاتجاه</th>
            </tr>
          </thead>
          <tbody>
            {dailyTrend.map((day) => {
              const isHighest = highestDay?.invDate === day.invDate;
              const barWidth = maxAmount > 0 ? (day.Amount / maxAmount) * 100 : 0;
              const hasData = day.Amount > 0;

              return (
                <tr
                  key={day.invDate}
                  className={`border-b border-border hover:bg-muted/50 transition-colors ${
                    isHighest ? 'bg-warning-soft' : ''
                  }`}
                >
                  <td className="py-2 px-2 text-sm whitespace-nowrap">
                    {formatExpenseDate(day.invDate)}
                  </td>
                  <td className={`py-2 px-2 text-sm font-medium ${hasData ? 'text-destructive' : 'text-muted-foreground'}`}>
                    {hasData ? formatCurrency(day.Amount) : '—'}
                  </td>
                  <td className="py-2 px-2 text-sm whitespace-nowrap text-muted-foreground">
                    {hasData ? formatExpenseNumber(day.Count) : '—'}
                  </td>
                  <td className="py-2 px-2 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      {hasData && (
                        <div className="flex-1 bg-muted rounded-full h-1.5 overflow-hidden max-w-[200px]">
                          <div
                            className="h-full bg-gradient-to-r from-destructive to-destructive transition-all duration-300"
                            style={{ width: `${barWidth}%` }}
                          ></div>
                        </div>
                      )}
                      {isHighest && (
                        <AlertCircle className="h-4 w-4 text-warning" />
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
