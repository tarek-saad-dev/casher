'use client';

import type { CategoryBreakdown } from '@/lib/types';
import {
  formatExpenseCurrency,
  formatExpenseNumber,
  formatExpensePercent,
} from './expenseFormat';

interface ExpenseCategoryBreakdownProps {
  categories: CategoryBreakdown[];
  totalExpenses: number;
  loading: boolean;
}

export default function ExpenseCategoryBreakdown({
  categories,
  totalExpenses,
  loading,
}: ExpenseCategoryBreakdownProps) {
  const formatCurrency = formatExpenseCurrency;

  const formatPercentage = formatExpensePercent;

  if (loading) {
    return (
      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
        <h3 className="text-lg font-semibold mb-4">التوزيع حسب الفئة</h3>
        <div className="space-y-3">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-12 bg-muted rounded animate-pulse"></div>
          ))}
        </div>
      </div>
    );
  }

  if (categories.length === 0) {
    return (
      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
        <h3 className="text-lg font-semibold mb-4">التوزيع حسب الفئة</h3>
        <div className="text-center py-8 text-muted-foreground">
          لا توجد بيانات للعرض
        </div>
      </div>
    );
  }

  return (
    <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
      <h3 className="text-lg font-semibold mb-4">التوزيع حسب الفئة</h3>
      
      {/* Mobile rows */}
      <ul className="divide-y divide-border md:hidden">
        {categories.map((category, index) => (
          <li key={category.ExpINID} className={`py-3 ${index < 3 ? 'bg-primary/5 -mx-3 px-3' : ''}`}>
            <div className="flex items-start justify-between gap-3">
              <span className="min-w-0 font-medium break-words">
                <span className="text-muted-foreground" dir="ltr">{formatExpenseNumber(index + 1)}. </span>
                {category.CatName}
              </span>
              <span className="shrink-0 font-bold text-destructive whitespace-nowrap" dir="ltr">
                {formatCurrency(category.Amount)}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              <span className="whitespace-nowrap">{formatExpenseNumber(category.Count)} معاملة</span>
              <span className="whitespace-nowrap">متوسط <span dir="ltr">{formatCurrency(category.AvgTransaction)}</span></span>
              <span className="whitespace-nowrap" dir="ltr">{formatPercentage(category.Percentage)}</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-destructive transition-all duration-500"
                style={{ width: `${Math.min(category.Percentage, 100)}%` }}
              />
            </div>
          </li>
        ))}
      </ul>

      <div className="hidden overflow-x-auto md:block">
        <table className="w-full">
          <thead>
            <tr className="border-b border-border">
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">#</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">الفئة</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">المبلغ</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">العدد</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">المتوسط</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">النسبة</th>
            </tr>
          </thead>
          <tbody>
            {categories.map((category, index) => {
              const isTop3 = index < 3;
              const barWidth = category.Percentage;
              
              return (
                <tr
                  key={category.ExpINID}
                  className={`border-b border-border hover:bg-muted/50 transition-colors ${
                    isTop3 ? 'bg-primary/5' : ''
                  }`}
                >
                  <td className="py-3 px-2 text-sm whitespace-nowrap">
                    {isTop3 && (
                      <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-primary/20 text-primary text-xs font-bold">
                        {formatExpenseNumber(index + 1)}
                      </span>
                    )}
                    {!isTop3 && <span className="text-muted-foreground">{formatExpenseNumber(index + 1)}</span>}
                  </td>
                  <td className="py-3 px-2 text-sm whitespace-nowrap font-medium">{category.CatName}</td>
                  <td className="py-3 px-2 text-sm whitespace-nowrap font-bold text-destructive">
                    {formatCurrency(category.Amount)}
                  </td>
                  <td className="py-3 px-2 text-sm whitespace-nowrap text-muted-foreground">
                    {formatExpenseNumber(category.Count)}
                  </td>
                  <td className="py-3 px-2 text-sm whitespace-nowrap text-muted-foreground">
                    {formatCurrency(category.AvgTransaction)}
                  </td>
                  <td className="py-3 px-2 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <div className="flex-1 bg-muted rounded-full h-2 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-destructive to-destructive transition-all duration-500"
                          style={{ width: `${Math.min(barWidth, 100)}%` }}
                        ></div>
                      </div>
                      <span className="text-sm font-medium text-muted-foreground min-w-[3rem] text-left">
                        {formatPercentage(category.Percentage)}
                      </span>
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
