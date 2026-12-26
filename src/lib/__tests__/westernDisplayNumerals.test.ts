import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  formatNumberByScript, formatCurrencyByScript, formatPercentByScript,
  formatDateByScript, formatArabicNumber, formatArabicCurrency,
  formatArabicPercent, formatArabicDate, toArabicDigits, toWesternDigits,
} from '@/lib/formatArabicNumbers';
import { formatTimeArabic, formatDateArabic } from '@/lib/bookingDateTime';
import { formatCurrencyAr, getArabicMonthLabel } from '@/lib/reports/reportFormatters';
import { formatCalendarDateAr } from '@/lib/timeUtils';

const ARABIC_DIGITS = /[\u0660-\u0669\u06f0-\u06f9]/;
const date = new Date('2026-12-26T10:34:00.000Z');

describe('Western numerals in Arabic system presentation', () => {
  it('formats money, counts and percentages in Western numerals, without changing precision or Arabic currency labels', () => {
    expect(formatArabicNumber(1234.5, { minimumFractionDigits: 2, maximumFractionDigits: 2 })).toBe('1,234.50');
    expect(formatNumberByScript(-1234.5, 'arab', { minimumFractionDigits: 2, maximumFractionDigits: 2 })).toContain('1,234.50');
    expect(formatCurrencyByScript(1234.5, 'arab', 2, 2)).toBe('\u20661,234.50 ج.م\u2069');
    expect(formatArabicCurrency(1234.5, 2, 2)).toBe('\u20661,234.50 ج.م\u2069');
    expect(formatPercentByScript(12.5, 'arab', 1)).toBe('\u206612.5%\u2069');
    expect(formatArabicPercent(12.5, 1)).toBe('\u206612.5%\u2069');
    expect(formatCurrencyAr(1234.5)).toContain('1,234.50');
  });

  it('keeps Arabic calendar labels and Cairo time while rendering Western dates', () => {
    const opts = { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' } as const;
    for (const label of [
      formatDateByScript(date, 'arab', opts),
      formatArabicDate(date, opts),
      formatDateArabic(date),
      formatCalendarDateAr('2026-12-26'),
      getArabicMonthLabel(2026, 12),
      formatTimeArabic(date),
    ]) {
      expect(label).not.toMatch(ARABIC_DIGITS);
      expect(label).toMatch(/[0-9]/);
    }
    expect(getArabicMonthLabel(2026, 12)).toContain('ديسمبر');
    expect(getArabicMonthLabel(2026, 12)).toContain('2026');
    expect(formatTimeArabic(date)).toBe('12:34 م');
  });

  it('does not allow legacy script or formatting options to re-enable Arabic digit output', () => {
    expect(formatNumberByScript(123, 'arab', { numberingSystem: 'arab' })).toBe('123');
    expect(formatArabicNumber(123, { numberingSystem: 'arabext' })).toBe('123');
    expect(formatDateByScript(date, 'arab', { timeZone: 'UTC', numberingSystem: 'arab', year: 'numeric' })).toBe('2026');
    expect(formatArabicDate(date, { timeZone: 'UTC', numberingSystem: 'arabext', year: 'numeric' })).toBe('2026');
    expect(toArabicDigits('12:٣٤-۵۶')).toBe('12:34-56');
    expect(toWesternDigits('12:٣٤-۵۶')).toBe('12:34-56');
  });

  it('guards explicit Arabic number/date formatters and browser-default locale calls throughout production sources, including employee ledger', () => {
    const forbidden = /(?:Intl\.(?:NumberFormat|DateTimeFormat)|\.toLocale(?:String|DateString|TimeString))\s*\(\s*['"]ar-EG['"]|\.toLocale(?:String|DateString|TimeString)\s*\(\s*\)/;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(path);
        } else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)
            && forbidden.test(readFileSync(path, 'utf8'))) {
          offenders.push(relative(process.cwd(), path));
        }
      }
    };
    walk(join(process.cwd(), 'src'));
    walk(join(process.cwd(), 'print-service'));
    expect(offenders).toEqual([]);
  });


  it('uses Western numerals in authored labels and examples, without an Arabic-digit display toggle', () => {
    const displayCopyPaths = [
      'src/app/admin/booking/operations/BookingOperationsDashboard.tsx',
      'src/app/api/treasury/daily-summary/route.ts',
      'src/app/api/treasury/invoice-reconciliation/route.ts',
      'src/app/api/treasury/receipt-audit/route.ts',
      'src/app/api/treasury/deduction-offset-review/route.ts',
      'src/app/reports/monthly/products/page.tsx',
      'src/components/hr/EmployeeHrFormModal.tsx',
      'src/components/hr/EmployeeTargetSettingsModal.tsx',
      'src/components/hr/employee-hr-form-utils.ts',
      'src/components/pos/DecemberGroupLookup.tsx',
      'src/components/pos/DecemberReception.tsx',
      'src/components/pos/ProductSellerSelect.tsx',
      'src/components/treasury/ReceiptAuditView.tsx',
      'src/components/treasury/TreasuryInvoiceCorrectionReport.tsx',
      'src/lib/availability/buildAvailabilityDecision.ts',
      'src/lib/booking/publicBookingOperations.ts',
      'src/components/reports/expenses/EmployeeAdvancesSection.tsx',
    ];
    for (const path of displayCopyPaths) {
      expect(readFileSync(join(process.cwd(), path), 'utf8'), path).not.toMatch(ARABIC_DIGITS);
    }
    const advances = readFileSync(join(process.cwd(), displayCopyPaths[displayCopyPaths.length - 1]), 'utf8');
    expect(advances).not.toContain('setNumberScript');
  });
});
