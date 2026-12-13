'use client';

import { useState } from 'react';
import { ArrowUpRight, ArrowDownRight, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import type { TreasuryMovement } from '@/lib/types/treasury';
import { getMovementTypeLabel, getMovementTypeSearchText } from '@/lib/treasury';

interface TreasuryMovementsTableProps {
  movements: TreasuryMovement[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  loading?: boolean;
  onPageChange: (page: number) => void;
}

export default function TreasuryMovementsTable({ 
  movements, 
  pagination,
  loading,
  onPageChange 
}: TreasuryMovementsTableProps) {
  const [searchTerm, setSearchTerm] = useState('');

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('ar-EG', {
      style: 'decimal',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount) + ' ج.م';
  };

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('ar-EG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };

  const filteredMovements = movements.filter(m =>
    searchTerm === '' ||
    getMovementTypeSearchText(m).includes(searchTerm.toLowerCase()) ||
    m.paymentMethodName?.includes(searchTerm) ||
    m.notes?.includes(searchTerm) ||
    m.userName?.includes(searchTerm)
  );

  const pageWindowStart = Math.max(1, Math.min(pagination.page - 2, pagination.totalPages - 4));

  if (loading) {
    return (
      <div className="min-w-0 rounded-xl border border-border bg-card p-3 sm:p-5 shadow-xs">
        <div role="status" aria-busy="true" className="animate-pulse space-y-3"><span className="sr-only">جاري تحميل الحركات</span>
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-16 bg-muted rounded-xl"></div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 rounded-xl border border-border bg-card p-3 sm:p-5 shadow-xs">
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div><h3 className="text-lg font-bold text-foreground">تفاصيل الحركات</h3><p className="mt-1 text-xs text-muted-foreground">البحث هنا في حركات الصفحة الحالية فقط.</p></div>

        {/* Search */}
        <div className="relative w-full sm:max-w-xs">
          <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            aria-label="بحث في الصفحة الحالية"
            placeholder="بحث بالنوع أو طريقة الدفع أو المستخدم..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="min-h-11 w-full rounded-xl border border-border bg-surface py-2 pe-12 ps-10 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {searchTerm && <button type="button" onClick={() => setSearchTerm('')} aria-label="مسح البحث" className="absolute inset-y-0 end-0 flex w-11 items-center justify-center text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" /></button>}
        </div>
      </div>
      {searchTerm && <p role="status" className="mb-3 text-xs text-muted-foreground">{filteredMovements.length} من {movements.length} حركة في الصفحة الحالية</p>}

      {/* Table */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full">
          <thead>
            <tr className="border-b border-border">
              <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground">ID</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground">النوع</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground">التاريخ</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground">الوقت</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground">طريقة الدفع</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground">الاتجاه</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground">المبلغ</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground">المستخدم</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-muted-foreground">ملاحظات</th>
            </tr>
          </thead>
          <tbody>
            {filteredMovements.length === 0 ? (
              <tr>
                <td colSpan={9} className="text-center py-8 text-muted-foreground">
                  {searchTerm ? 'لا توجد حركات مطابقة في الصفحة الحالية' : 'لا توجد حركات'}
                </td>
              </tr>
            ) : (
              filteredMovements.map((movement) => (
                <tr
                  key={movement.id}
                  className="border-b border-border/60 hover:bg-muted/50 transition-colors"
                >
                  <td className="py-3 px-4 text-sm text-muted-foreground">
                    #{movement.invId}
                  </td>
                  <td className="py-3 px-4">
                    <span className="text-sm text-foreground font-medium">
                      {getMovementTypeLabel(movement)}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-sm text-muted-foreground">
                    {formatDate(movement.invDate)}
                  </td>
                  <td className="py-3 px-4 text-sm text-muted-foreground">
                    {movement.invTime}
                  </td>
                  <td className="py-3 px-4">
                    <span className="text-sm text-foreground">
                      {movement.paymentMethodName}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    {movement.inOut === 'in' ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-success/10 text-success border border-success/20 rounded-full text-xs font-medium">
                        <ArrowUpRight className="h-3 w-3" />
                        وارد
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-destructive/10 text-destructive border border-destructive/20 rounded-full text-xs font-medium">
                        <ArrowDownRight className="h-3 w-3" />
                        صادر
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <span className={`text-sm font-bold ${
                      movement.inOut === 'in' ? 'text-success' : 'text-destructive'
                    }`}>
                      {formatCurrency(movement.amount)}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-sm text-muted-foreground">
                    {movement.userName || '—'}
                  </td>
                  <td className="max-w-xs break-words py-3 px-4 text-sm text-muted-foreground">
                    {movement.notes || '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="space-y-2 md:hidden">
        {filteredMovements.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{searchTerm ? 'لا توجد حركات مطابقة في الصفحة الحالية' : 'لا توجد حركات'}</p>
        ) : filteredMovements.map(movement => (
          <article key={movement.id} className="min-w-0 rounded-lg border border-border bg-surface p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h4 className="break-words text-sm font-semibold text-foreground">{getMovementTypeLabel(movement)}</h4>
                <p className="mt-1 text-xs text-muted-foreground">#{movement.invId} · {formatDate(movement.invDate)} · {movement.invTime}</p>
              </div>
              <div className={`text-end ${movement.inOut === 'in' ? 'text-success' : 'text-destructive'}`}>
                <span className="text-xs font-medium">{movement.inOut === 'in' ? 'وارد' : 'صادر'}</span>
                <p className="break-words text-base font-bold tabular-nums">{formatCurrency(movement.amount)}</p>
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-2 text-xs">
              <div className="min-w-0"><dt className="text-muted-foreground">طريقة الدفع</dt><dd className="mt-1 break-words font-medium text-foreground">{movement.paymentMethodName || '—'}</dd></div>
              <div className="min-w-0"><dt className="text-muted-foreground">المستخدم</dt><dd className="mt-1 break-words text-foreground">{movement.userName || '—'}</dd></div>
              {movement.notes && <div className="col-span-2 min-w-0"><dt className="text-muted-foreground">ملاحظات</dt><dd className="mt-1 whitespace-pre-wrap break-words text-foreground">{movement.notes}</dd></div>}
            </dl>
          </article>
        ))}
      </div>

      {/* Pagination */}
      {pagination.totalPages > 1 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div className="text-sm text-muted-foreground">
            صفحة {pagination.page} من {pagination.totalPages} ({pagination.total} حركة)
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              aria-label="الصفحة السابقة"
              onClick={() => onPageChange(pagination.page - 1)}
              disabled={pagination.page === 1}
              className="flex size-11 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronRight className="h-4 w-4" />
            </button>

            <div className="flex flex-wrap items-center gap-1">
              {[...Array(Math.min(5, pagination.totalPages))].map((_, i) => {
                const pageNum = pageWindowStart + i;
                return (
                  <button
                    key={pageNum}
                    type="button"
                    aria-label={`صفحة ${pageNum}`}
                    aria-current={pagination.page === pageNum ? 'page' : undefined}
                    onClick={() => onPageChange(pageNum)}
                    className={`min-h-11 min-w-11 rounded-lg px-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      pagination.page === pageNum
                        ? 'bg-primary/20 text-primary border border-primary/30'
                        : 'bg-muted text-muted-foreground border border-border hover:bg-muted/80'
                    }`}
                  >
                    {pageNum}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              aria-label="الصفحة التالية"
              onClick={() => onPageChange(pagination.page + 1)}
              disabled={pagination.page === pagination.totalPages}
              className="flex size-11 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
