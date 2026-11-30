/**
 * Partners Report minimum period — reports are available from June 2026 onward.
 * Months use calendar convention: January = 1, December = 12.
 *
 * Default open period is always the previous Cairo calendar month — partners
 * typically review last month's closing when they open the report.
 */

import { getCairoCalendarDate } from '@/lib/businessDate';
import { isPartnerOnlyUser } from '@/lib/partnerAccess';

export const PARTNERS_REPORT_MIN_YEAR = 2026;
export const PARTNERS_REPORT_MIN_MONTH = 6;

export const PARTNERS_REPORT_MIN_DATE = {
  year: PARTNERS_REPORT_MIN_YEAR,
  month: PARTNERS_REPORT_MIN_MONTH,
} as const;

export const PARTNERS_REPORT_MIN_PERIOD_ERROR =
  'تقارير الشركاء متاحة بداية من يونيو 2026';

export const PARTNERS_REPORT_PREVIOUS_MONTH_DISABLED_TITLE =
  'لا توجد تقارير متاحة قبل يونيو 2026';

export function isBeforePartnersReportMinimum(year: number, month: number): boolean {
  if (!Number.isFinite(year) || !Number.isFinite(month)) return true;
  if (year < PARTNERS_REPORT_MIN_YEAR) return true;
  if (year === PARTNERS_REPORT_MIN_YEAR && month < PARTNERS_REPORT_MIN_MONTH) return true;
  return false;
}

export function isAtPartnersReportMinimum(year: number, month: number): boolean {
  return year === PARTNERS_REPORT_MIN_YEAR && month === PARTNERS_REPORT_MIN_MONTH;
}

export function clampPartnersReportMonth(
  year: number,
  month: number,
  maximum?: { year: number; month: number }
): { year: number; month: number } {
  if (isBeforePartnersReportMinimum(year, month)) {
    return {
      year: PARTNERS_REPORT_MIN_YEAR,
      month: PARTNERS_REPORT_MIN_MONTH,
    };
  }
  if (maximum && isAfterPartnersReportMaximum(year, month, maximum)) return maximum;
  return { year, month };
}

export function getPartnersReportAllowedYears(now: Date = new Date(), maximum?: { year: number; month: number }): number[] {
  const cairoYear = Number(getCairoCalendarDate(now).slice(0, 4));
  const maxYear = maximum?.year ?? ((Number.isFinite(cairoYear) ? cairoYear : now.getFullYear()) + 1);
  const years: number[] = [];
  for (let y = PARTNERS_REPORT_MIN_YEAR; y <= maxYear; y += 1) {
    years.push(y);
  }
  return years;
}

export function getPartnersReportAllowedMonths(year: number, maximum?: { year: number; month: number }): number[] {
  const startMonth = year === PARTNERS_REPORT_MIN_YEAR ? PARTNERS_REPORT_MIN_MONTH : 1;
  const months: number[] = [];
  const endMonth = maximum ? (year > maximum.year ? 0 : year === maximum.year ? maximum.month : 12) : 12;
  for (let m = startMonth; m <= endMonth; m += 1) {
    months.push(m);
  }
  return months;
}

/** Shift a calendar year/month back by one month. */
export function shiftPartnersReportMonthBack(
  year: number,
  month: number
): { year: number; month: number } {
  if (month <= 1) return { year: year - 1, month: 12 };
  return { year, month: month - 1 };
}

/**
 * Default month for partners report ("شهر المراجعة").
 * Always the previous Cairo calendar month (clamped to June 2026+).
 */
export function getPartnersReportCurrentMonth(
  now: Date = new Date()
): { year: number; month: number } {
  const calendar = getCairoCalendarDate(now);
  const [yearStr, monthStr] = calendar.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const previous = shiftPartnersReportMonthBack(year, month);
  return clampPartnersReportMonth(previous.year, previous.month);
}

export function validatePartnersReportMinimumPeriod(
  year: number,
  month: number
): string | null {
  if (isBeforePartnersReportMinimum(year, month)) {
    return PARTNERS_REPORT_MIN_PERIOD_ERROR;
  }
  return null;
}

/** Partner visibility uses the calendar midnight in Cairo, never operational-day grace. */
export function getPartnersReportMaximum(now: Date = new Date()): { year: number; month: number } {
  const [year, month] = getCairoCalendarDate(now).split('-').map(Number);
  return shiftPartnersReportMonthBack(year, month);
}

export function isAfterPartnersReportMaximum(year: number, month: number, maximum: { year: number; month: number }): boolean {
  return year > maximum.year || (year === maximum.year && month > maximum.month);
}

export const PARTNERS_REPORT_UNPUBLISHED_ERROR = 'تقرير هذا الشهر غير متاح للشركاء حتى بداية الشهر التالي';

export function restrictPartnersReportPeriod(access: { roles: string[]; isSuperAdmin?: boolean; userLevel?: string }): boolean {
  return !access.isSuperAdmin && access.userLevel !== 'admin' && isPartnerOnlyUser(access.roles);
}
