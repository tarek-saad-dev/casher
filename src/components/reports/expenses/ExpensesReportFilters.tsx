'use client';

import { Button } from '@/components/ui/button';
import { RefreshCw } from 'lucide-react';
import { formatExpenseNumber } from './expenseFormat';

interface ExpensesReportFiltersProps {
  month: number;
  year: number;
  onMonthChange: (month: number) => void;
  onYearChange: (year: number) => void;
  onUpdate: () => void;
  loading: boolean;
}

const ARABIC_MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
];

export default function ExpensesReportFilters({
  month,
  year,
  onMonthChange,
  onYearChange,
  onUpdate,
  loading,
}: ExpensesReportFiltersProps) {
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: currentYear - 2019 }, (_, i) => 2020 + i);

  return (
    <div className="grid grid-cols-2 gap-3 p-3 sm:flex sm:items-center sm:gap-4 sm:p-4 bg-card border border-border rounded-lg">
      <div className="flex min-w-0 items-center gap-2">
        <label className="shrink-0 text-sm font-medium">الشهر:</label>
        <select
          value={month}
          onChange={(e) => onMonthChange(parseInt(e.target.value))}
          className="min-h-11 min-w-0 flex-1 px-3 py-2 border border-border rounded-md bg-background text-sm sm:min-h-9 sm:flex-none"
          disabled={loading}
        >
          {ARABIC_MONTHS.map((monthName, index) => (
            <option key={index + 1} value={index + 1}>
              {monthName}
            </option>
          ))}
        </select>
      </div>

      <div className="flex min-w-0 items-center gap-2">
        <label className="shrink-0 text-sm font-medium">السنة:</label>
        <select
          value={year}
          onChange={(e) => onYearChange(parseInt(e.target.value))}
          className="min-h-11 min-w-0 flex-1 px-3 py-2 border border-border rounded-md bg-background text-sm sm:min-h-9 sm:flex-none"
          disabled={loading}
        >
          {years.map((y) => (
            <option key={y} value={y}>
              {formatExpenseNumber(y)}
            </option>
          ))}
        </select>
      </div>

      <Button
        onClick={onUpdate}
        disabled={loading}
        size="sm"
        className="col-span-2 min-h-11 gap-2 sm:col-span-1 sm:min-h-8"
      >
        {loading ? (
          <RefreshCw className="h-4 w-4 animate-spin" />
        ) : (
          <RefreshCw className="h-4 w-4" />
        )}
        تحديث
      </Button>
    </div>
  );
}
