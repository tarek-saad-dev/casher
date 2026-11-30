'use client';

import { ChevronLeft, ChevronRight, RefreshCw, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { ARABIC_MONTHS } from './partnersReportUtils';
import {
  getPartnersReportAllowedMonths,
  getPartnersReportAllowedYears,
  isAtPartnersReportMinimum,
  PARTNERS_REPORT_PREVIOUS_MONTH_DISABLED_TITLE,
} from '@/lib/reports/partnersReportPeriod';

interface PartnersReportFiltersProps {
  year: number;
  month: number;
  loading: boolean;
  lastRefresh: Date | null;
  isCurrentMonth: boolean;
  maximum?: { year: number; month: number };
  onYearChange: (year: number) => void;
  onMonthChange: (month: number) => void;
  onPreviousMonth: () => void;
  onNextMonth: () => void;
  onCurrentMonth: () => void;
  onRefresh: () => void;
  onPrint: () => void;
  printLoading?: boolean;
  /** Manager/admin staff only — hidden from partners and other roles. */
  showPrint?: boolean;
}

const touchButtonClass =
  'min-h-11 border-border bg-muted text-foreground hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-warning/50';

export default function PartnersReportFilters({
  year,
  month,
  loading,
  lastRefresh,
  isCurrentMonth,
  maximum,
  onYearChange,
  onMonthChange,
  onPreviousMonth,
  onNextMonth,
  onCurrentMonth,
  onRefresh,
  onPrint,
  printLoading = false,
  showPrint = false,
}: PartnersReportFiltersProps) {
  const allowedYears = getPartnersReportAllowedYears(new Date(), maximum);
  const allowedMonths = getPartnersReportAllowedMonths(year, maximum);
  const isNextMonthDisabled = Boolean(maximum && (year > maximum.year || (year === maximum.year && month >= maximum.month)));
  const isPreviousMonthDisabled = isAtPartnersReportMinimum(year, month);

  return (
    <div className="print:hidden w-full min-w-0 bg-card border border-border rounded-xl p-3 sm:p-4 space-y-3">
      {/* Row 1: month + year */}
      <div className="grid grid-cols-2 gap-2 sm:gap-3">
        <Select value={String(month)} onValueChange={(v) => onMonthChange(parseInt(v, 10))}>
          <SelectTrigger
            aria-label="اختيار الشهر"
            className="w-full min-h-11 h-11 border-border bg-muted text-foreground text-sm"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {allowedMonths.map((monthValue) => (
              <SelectItem key={monthValue} value={String(monthValue)}>
                {ARABIC_MONTHS[monthValue - 1]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={String(year)} onValueChange={(v) => onYearChange(parseInt(v, 10))}>
          <SelectTrigger
            aria-label="اختيار السنة"
            className="w-full min-h-11 h-11 border-border bg-muted text-foreground text-sm"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {allowedYears.map((y) => (
              <SelectItem key={y} value={String(y)}>
                {y}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Row 2: navigation */}
      <div className="grid grid-cols-3 gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onPreviousMonth}
          disabled={isPreviousMonthDisabled}
          title={
            isPreviousMonthDisabled
              ? PARTNERS_REPORT_PREVIOUS_MONTH_DISABLED_TITLE
              : undefined
          }
          aria-label="الشهر السابق"
          className={`${touchButtonClass} px-2 text-xs sm:text-sm disabled:opacity-40 disabled:pointer-events-none disabled:cursor-not-allowed`}
        >
          <ChevronRight className="h-4 w-4 shrink-0" aria-hidden />
          <span className="truncate sm:hidden">السابق</span>
          <span className="truncate hidden sm:inline">الشهر السابق</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          onClick={onCurrentMonth}
          disabled={isCurrentMonth}
          aria-label="شهر المراجعة"
          title="الشهر السابق من التقويم — شهر التقفيل المعتاد"
          className="min-h-11 border-warning/30 bg-warning-soft text-warning hover:bg-warning-soft disabled:opacity-50 text-xs sm:text-sm px-2 focus-visible:ring-2 focus-visible:ring-warning/50"
        >
          <span className="truncate sm:hidden">مراجعة</span>
          <span className="truncate hidden sm:inline">شهر المراجعة</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          onClick={onNextMonth}
          disabled={isNextMonthDisabled}
          title={isNextMonthDisabled ? 'يتاح تقرير الشهر الجديد في أول الشهر التالي' : undefined}
          aria-label="الشهر التالي"
          className={`${touchButtonClass} px-2 text-xs sm:text-sm disabled:opacity-40 disabled:cursor-not-allowed`}
        >
          <span className="truncate sm:hidden">التالي</span>
          <span className="truncate hidden sm:inline">الشهر التالي</span>
          <ChevronLeft className="h-4 w-4 shrink-0" aria-hidden />
        </Button>
      </div>

      {maximum && <p className="text-xs text-muted-foreground">تقارير الشهور المكتملة فقط — يتاح تقرير كل شهر في اليوم الأول من الشهر التالي.</p>}

      {/* Row 3: refresh + print (print is manager/admin staff only) */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        {lastRefresh && (
          <span className="text-xs text-muted-foreground text-center sm:text-right">
            آخر تحديث: {lastRefresh.toLocaleTimeString('ar-EG')}
          </span>
        )}
        <div
          className={
            showPrint
              ? 'grid grid-cols-2 gap-2 sm:flex sm:gap-2 sm:ms-auto'
              : 'flex sm:ms-auto'
          }
        >
          <Button
            type="button"
            variant="outline"
            onClick={onRefresh}
            disabled={loading}
            aria-label="تحديث التقرير"
            className={`${touchButtonClass} w-full sm:w-auto text-sm`}
          >
            <RefreshCw className={`h-4 w-4 shrink-0 ${loading ? 'animate-spin' : ''}`} aria-hidden />
            تحديث
          </Button>
          {showPrint ? (
            <Button
              type="button"
              variant="outline"
              onClick={onPrint}
              disabled={loading || printLoading}
              aria-label="طباعة التقرير"
              aria-busy={printLoading}
              className={`${touchButtonClass} w-full sm:w-auto text-sm`}
            >
              <Printer className={`h-4 w-4 shrink-0 ${printLoading ? 'animate-pulse' : ''}`} aria-hidden />
              <span className="sm:hidden">{printLoading ? 'جارٍ…' : 'طباعة'}</span>
              <span className="hidden sm:inline">
                {printLoading ? 'جارٍ تجهيز ملف A4…' : 'طباعة التقرير'}
              </span>
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
