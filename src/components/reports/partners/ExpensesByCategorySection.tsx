'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronLeft, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import type { PartnersExpenseCategoryTransaction } from '@/lib/types/partners-report';
import { formatArabicDate, toWesternDigits } from '@/lib/formatArabicNumbers';
import { formatPartnersCurrency, formatPartnersPercent } from './partnersReportUtils';

interface ExpensesByCategorySectionProps {
  year: number;
  month: number;
  rows: PartnersMonthlyReportResponse['expensesByCategory'];
  totalOperatingExpenses: number;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

type CategoryRow = PartnersMonthlyReportResponse['expensesByCategory'][number];

interface CategoryDetailsCacheEntry {
  transactions: PartnersExpenseCategoryTransaction[];
  loading: boolean;
  error: string | null;
}

function getCategoryKey(row: CategoryRow): string {
  return `${row.categoryId ?? 'null'}::${row.categoryName}`;
}

function formatExpenseDate(dateStr: string): string {
  if (!dateStr) return '—';
  const parsed = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return '—';
  return formatArabicDate(parsed, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatExpenseTime(time: string | null): string {
  if (!time) return '—';
  return toWesternDigits(time);
}

function TableSkeleton() {
  return (
    <div className="space-y-3">
      {[...Array(5)].map((_, i) => (
        <div key={i} className="h-14 sm:h-10 bg-muted rounded animate-pulse" />
      ))}
    </div>
  );
}

function TransactionDetailCard({
  transaction,
}: {
  transaction: PartnersExpenseCategoryTransaction;
}) {
  return (
    <div className="rounded-lg border border-border bg-background p-3 space-y-2.5 min-w-0">
      <div className="flex items-start justify-between gap-2 min-w-0">
        <span className="text-xs text-muted-foreground shrink-0">التاريخ</span>
        <span className="text-sm text-foreground tabular-nums text-left">
          {formatExpenseDate(transaction.date)}
          {transaction.time ? ` — ${formatExpenseTime(transaction.time)}` : ''}
        </span>
      </div>
      <div className="flex items-start justify-between gap-2 min-w-0">
        <span className="text-xs text-muted-foreground shrink-0">البيان</span>
        <span className="text-sm text-foreground text-left break-words min-w-0">
          {transaction.notes?.trim() || 'بدون بيان'}
        </span>
      </div>
      <div className="flex items-start justify-between gap-2 min-w-0">
        <span className="text-xs text-muted-foreground shrink-0">طريقة الدفع</span>
        <span className="text-sm text-foreground text-left break-words">
          {transaction.paymentMethod?.trim() || 'غير محددة'}
        </span>
      </div>
      <div className="flex items-start justify-between gap-2 min-w-0 border-t border-border pt-2">
        <span className="text-xs text-muted-foreground shrink-0">المبلغ</span>
        <span className="text-base font-bold text-destructive tabular-nums">
          {formatPartnersCurrency(transaction.amount)}
        </span>
      </div>
    </div>
  );
}

function CategoryDetailsPanel({
  row,
  cacheEntry,
  onRetry,
}: {
  row: CategoryRow;
  cacheEntry: CategoryDetailsCacheEntry | undefined;
  onRetry: () => void;
}) {
  const loadedTx = cacheEntry?.transactions;
  const loadedCount = loadedTx?.length;
  const loadedTotal =
    loadedTx && loadedTx.length > 0
      ? loadedTx.reduce((sum, tx) => sum + tx.amount, 0)
      : null;
  const displayCount = loadedCount != null && !cacheEntry?.loading ? loadedCount : row.transactionCount;
  const displayTotal =
    loadedTotal != null && !cacheEntry?.loading ? loadedTotal : row.totalAmount;

  return (
    <div className="border-t border-border bg-background px-3 py-3 sm:px-4 sm:py-4 animate-in fade-in slide-in-from-top-1 duration-200">
      <div className="mb-3">
        <p className="text-sm font-semibold text-foreground break-words">
          تفاصيل فئة: {row.categoryName}
        </p>
        <p className="text-xs text-muted-foreground mt-1">
          {displayCount} عملية — بإجمالي {formatPartnersCurrency(displayTotal)}
        </p>
      </div>

      {cacheEntry?.loading ? (
        <div className="flex items-center justify-center gap-2 py-6 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          <span className="text-sm">جاري تحميل المعاملات...</span>
        </div>
      ) : cacheEntry?.error ? (
        <div className="flex flex-col items-center gap-3 py-4 px-2">
          <div className="flex items-center gap-2 text-destructive text-sm text-center">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
            <span className="break-words">{cacheEntry.error}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full sm:w-auto border-border"
            onClick={(event) => {
              event.stopPropagation();
              onRetry();
            }}
          >
            إعادة المحاولة
          </Button>
        </div>
      ) : cacheEntry?.transactions.length ? (
        <div className="space-y-2 md:hidden print:hidden">
          {cacheEntry.transactions.map((transaction) => (
            <TransactionDetailCard key={transaction.id} transaction={transaction} />
          ))}
        </div>
      ) : (
        <div className="py-4 text-center text-sm text-muted-foreground">
          لا توجد معاملات لهذه الفئة في الشهر المحدد
        </div>
      )}

      {cacheEntry?.transactions.length ? (
        <div className="hidden md:block print:hidden overflow-x-auto">
          <table className="w-full text-xs min-w-[520px]">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th className="text-right py-2 px-2 font-medium">التاريخ</th>
                <th className="text-right py-2 px-2 font-medium">الوقت</th>
                <th className="text-right py-2 px-2 font-medium">البيان / الملاحظة</th>
                <th className="text-right py-2 px-2 font-medium">طريقة الدفع</th>
                <th className="text-right py-2 px-2 font-medium">المبلغ</th>
              </tr>
            </thead>
            <tbody>
              {cacheEntry.transactions.map((transaction) => (
                <tr
                  key={transaction.id}
                  className="border-b border-border last:border-0"
                >
                  <td className="py-2 px-2 text-foreground whitespace-nowrap tabular-nums">
                    {formatExpenseDate(transaction.date)}
                  </td>
                  <td className="py-2 px-2 text-muted-foreground whitespace-nowrap tabular-nums">
                    {formatExpenseTime(transaction.time)}
                  </td>
                  <td className="py-2 px-2 text-muted-foreground break-words max-w-xs">
                    {transaction.notes?.trim() || 'بدون بيان'}
                  </td>
                  <td className="py-2 px-2 text-muted-foreground break-words">
                    {transaction.paymentMethod?.trim() || 'غير محددة'}
                  </td>
                  <td className="py-2 px-2 text-destructive font-semibold tabular-nums whitespace-nowrap">
                    {formatPartnersCurrency(transaction.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

export default function ExpensesByCategorySection({
  year,
  month,
  rows,
  totalOperatingExpenses,
  loading,
  error,
  onRetry,
}: ExpensesByCategorySectionProps) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [detailsCache, setDetailsCache] = useState<Record<string, CategoryDetailsCacheEntry>>({});

  useEffect(() => {
    setExpandedKey(null);
    setDetailsCache({});
  }, [year, month]);

  const fetchCategoryDetails = useCallback(
    async (row: CategoryRow, cacheKey: string) => {
      setDetailsCache((prev) => ({
        ...prev,
        [cacheKey]: {
          transactions: prev[cacheKey]?.transactions ?? [],
          loading: true,
          error: null,
        },
      }));

      try {
        const params = new URLSearchParams({
          year: String(year),
          month: String(month),
          categoryId: row.categoryId == null ? 'null' : String(row.categoryId),
          categoryName: row.categoryName,
        });

        const response = await fetch(
          `/api/admin/reports/partners/expense-category-details?${params.toString()}`
        );

        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || 'فشل تحميل تفاصيل الفئة');
        }

        const data = await response.json();
        setDetailsCache((prev) => ({
          ...prev,
          [cacheKey]: {
            transactions: data.transactions ?? [],
            loading: false,
            error: null,
          },
        }));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'حدث خطأ غير متوقع';
        setDetailsCache((prev) => ({
          ...prev,
          [cacheKey]: {
            transactions: prev[cacheKey]?.transactions ?? [],
            loading: false,
            error: message,
          },
        }));
      }
    },
    [year, month]
  );

  const toggleCategory = useCallback(
    (row: CategoryRow) => {
      const cacheKey = getCategoryKey(row);

      if (expandedKey === cacheKey) {
        setExpandedKey(null);
        return;
      }

      setExpandedKey(cacheKey);

      const cached = detailsCache[cacheKey];
      if (!cached || (!cached.transactions.length && !cached.loading && !cached.error)) {
        void fetchCategoryDetails(row, cacheKey);
      }
    },
    [detailsCache, expandedKey, fetchCategoryDetails]
  );

  const totalTransactions = rows.reduce((sum, r) => sum + r.transactionCount, 0);

  return (
    <section className="w-full min-w-0 bg-card border border-border rounded-xl p-3 sm:p-4 md:p-6 print:break-inside-avoid print:bg-white print:border-zinc-300">
      <div className="mb-3 sm:mb-4">
        <h2 className="text-base sm:text-lg font-bold text-foreground print:text-black">
          مصروفات التشغيل الأخرى
        </h2>
        <p className="text-xs sm:text-sm text-muted-foreground print:text-zinc-600 mt-1">
          بعد استبعاد الرواتب والسلف والتسويات الخاصة بالموظفين
        </p>
      </div>

      {error ? (
        <div className="flex flex-col items-center gap-4 py-6 px-3 w-full min-w-0">
          <div className="flex items-center gap-2 text-destructive text-sm text-center">
            <AlertCircle className="h-5 w-5 shrink-0" aria-hidden />
            <span className="break-words">{error}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={onRetry}
            className="print:hidden min-h-11 w-full sm:w-auto border-border"
          >
            إعادة المحاولة
          </Button>
        </div>
      ) : loading && rows.length === 0 ? (
        <TableSkeleton />
      ) : rows.length === 0 ? (
        <div className="text-center py-8 sm:py-10 text-sm text-muted-foreground print:text-zinc-600 px-2">
          لا توجد مصروفات تشغيل أخرى في الشهر المحدد
        </div>
      ) : (
        <>
          {/* Mobile: accordion cards */}
          <div className="md:hidden print:hidden space-y-2">
            {rows.map((row) => {
              const cacheKey = getCategoryKey(row);
              const isExpanded = expandedKey === cacheKey;
              const cacheEntry = detailsCache[cacheKey];

              return (
                <div
                  key={cacheKey}
                  className="w-full min-w-0 rounded-lg border border-border bg-background overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => toggleCategory(row)}
                    aria-expanded={isExpanded}
                    aria-controls={`category-details-${cacheKey}`}
                    className="w-full min-h-11 flex items-center gap-2 p-3 text-right focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warning/50 focus-visible:ring-inset"
                  >
                    <span
                      className={`inline-flex shrink-0 transition-transform duration-200 ${
                        isExpanded ? 'rotate-180' : ''
                      }`}
                      aria-hidden
                    >
                      <ChevronDown className="h-5 w-5 text-muted-foreground" />
                    </span>
                    <span className="flex-1 min-w-0 text-right">
                      <span className="block text-sm font-semibold text-foreground break-words">
                        {row.categoryName}
                      </span>
                      <span className="block text-xs text-muted-foreground mt-0.5">
                        {row.transactionCount} عملية — {formatPartnersPercent(row.percentage)}
                      </span>
                    </span>
                    <span className="text-base font-bold text-destructive tabular-nums shrink-0">
                      {formatPartnersCurrency(row.totalAmount)}
                    </span>
                  </button>

                  {isExpanded && (
                    <div id={`category-details-${cacheKey}`}>
                      <CategoryDetailsPanel
                        row={row}
                        cacheEntry={cacheEntry}
                        onRetry={() => void fetchCategoryDetails(row, cacheKey)}
                      />
                    </div>
                  )}
                </div>
              );
            })}

            <div className="rounded-lg border border-destructive/30 bg-destructive-soft p-3 space-y-1">
              <div className="flex justify-between gap-2">
                <span className="text-sm font-bold text-foreground">الإجمالي</span>
                <span className="text-base font-bold text-destructive tabular-nums">
                  {formatPartnersCurrency(totalOperatingExpenses)}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {totalTransactions} عملية — {totalOperatingExpenses > 0 ? '100%' : '—'}
              </p>
            </div>
          </div>

          {/* Desktop + print: table */}
          <div className="hidden md:block print:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-muted-foreground print:border-zinc-300 print:text-zinc-600">
                  <th className="text-right py-3 px-2 font-medium">الفئة</th>
                  <th className="text-right py-3 px-2 font-medium">عدد المعاملات</th>
                  <th className="text-right py-3 px-2 font-medium">المبلغ</th>
                  <th className="text-right py-3 px-2 font-medium">النسبة</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const cacheKey = getCategoryKey(row);
                  const isExpanded = expandedKey === cacheKey;
                  const cacheEntry = detailsCache[cacheKey];

                  return (
                    <Fragment key={cacheKey}>
                      <tr
                        role="button"
                        tabIndex={0}
                        aria-expanded={isExpanded}
                        onClick={() => toggleCategory(row)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            toggleCategory(row);
                          }
                        }}
                        className="border-b border-border hover:bg-surface-muted cursor-pointer transition-colors print:break-inside-avoid print:hover:bg-transparent"
                      >
                        <td className="py-3 px-2 text-foreground font-medium print:text-black">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`inline-flex shrink-0 transition-transform duration-200 print:hidden ${
                                isExpanded ? 'rotate-90' : ''
                              }`}
                              aria-hidden
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 text-muted-foreground" />
                              ) : (
                                <ChevronLeft className="h-4 w-4 text-muted-foreground" />
                              )}
                            </span>
                            <span className="break-words">{row.categoryName}</span>
                          </div>
                        </td>
                        <td className="py-3 px-2 text-muted-foreground print:text-zinc-600 tabular-nums">
                          {row.transactionCount}
                        </td>
                        <td className="py-3 px-2 text-destructive font-bold print:text-rose-700 tabular-nums">
                          {formatPartnersCurrency(row.totalAmount)}
                        </td>
                        <td className="py-3 px-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="flex-1 bg-muted rounded-full h-2 overflow-hidden print:hidden">
                              <div
                                className="h-full bg-destructive-soft"
                                style={{ width: `${Math.min(row.percentage, 100)}%` }}
                              />
                            </div>
                            <span className="text-muted-foreground min-w-[3rem] print:text-zinc-600 tabular-nums">
                              {formatPartnersPercent(row.percentage)}
                            </span>
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="print:hidden">
                          <td colSpan={4} className="p-0 border-b border-border">
                            <CategoryDetailsPanel
                              row={row}
                              cacheEntry={cacheEntry}
                              onRetry={() => void fetchCategoryDetails(row, cacheKey)}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                <tr className="bg-muted font-bold print:break-inside-avoid print:bg-zinc-100">
                  <td className="py-3 px-2 text-foreground print:text-black">الإجمالي</td>
                  <td className="py-3 px-2 text-foreground print:text-zinc-700 tabular-nums">
                    {totalTransactions}
                  </td>
                  <td className="py-3 px-2 text-destructive print:text-rose-700 tabular-nums">
                    {formatPartnersCurrency(totalOperatingExpenses)}
                  </td>
                  <td className="py-3 px-2 text-foreground print:text-zinc-700">
                    {totalOperatingExpenses > 0 ? '100%' : '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
