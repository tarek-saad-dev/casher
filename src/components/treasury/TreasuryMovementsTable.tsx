'use client';

import { useState } from 'react';
import { ArrowUpRight, ArrowDownRight, ChevronLeft, ChevronRight, Search } from 'lucide-react';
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

const amountFmt = new Intl.NumberFormat('ar-EG-u-nu-latn', {
  style: 'decimal',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatSignedAmount(m: TreasuryMovement): string {
  const sign = m.inOut === 'in' ? '+' : '−';
  return `${sign}${amountFmt.format(Math.abs(m.amount))} ج.م`;
}

/** Single-line western-digit date, e.g. 21/12/2026. */
function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-GB', { timeZone: 'Africa/Cairo' });
}

/** Normalize "19.44", "17:45:42", ISO datetimes → "19:44" (24h). */
function formatTime(m: TreasuryMovement): string {
  const raw = (m.invTime || '').trim();
  const match = raw.match(/(\d{1,2})[.:](\d{2})/);
  if (match) return `${match[1].padStart(2, '0')}:${match[2]}`;
  const d = new Date(m.invDate);
  if (!isNaN(d.getTime()) && /T\d{2}:\d{2}/.test(m.invDate)) {
    return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Cairo' });
  }
  return raw || '—';
}

function DirectionBadge({ inOut }: { inOut: 'in' | 'out' }) {
  return inOut === 'in' ? (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-success-soft text-success border border-success/20 rounded-full text-xs font-medium whitespace-nowrap">
      <ArrowUpRight className="h-3 w-3" aria-hidden />
      وارد
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-destructive-soft text-destructive border border-destructive/20 rounded-full text-xs font-medium whitespace-nowrap">
      <ArrowDownRight className="h-3 w-3" aria-hidden />
      صادر
    </span>
  );
}

export default function TreasuryMovementsTable({
  movements,
  pagination,
  loading,
  onPageChange,
}: TreasuryMovementsTableProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [direction, setDirection] = useState<'all' | 'in' | 'out'>('all');

  const filteredMovements = movements.filter(
    (m) =>
      (direction === 'all' || m.inOut === direction) &&
      (searchTerm === '' ||
      getMovementTypeSearchText(m).includes(searchTerm.toLowerCase()) ||
      m.paymentMethodName?.includes(searchTerm) ||
      m.notes?.includes(searchTerm) ||
      m.userName?.includes(searchTerm) ||
      m.catName?.includes(searchTerm) ||
      m.shiftName?.includes(searchTerm) ||
      String(m.invId ?? '').includes(searchTerm)),
  );

  if (loading) {
    return (
      <div className="bg-card border border-border rounded-2xl p-5 shadow-xs">
        <div className="animate-pulse space-y-3">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-16 bg-muted rounded-xl"></div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="bg-card border border-border rounded-2xl p-3 sm:p-5 shadow-xs">
      {/* Header */}
      <div className="flex flex-col gap-3 mb-5 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="text-xl font-bold text-foreground tracking-tight">تفاصيل الحركات</h3>
        <div className="flex items-center gap-1" role="group" aria-label="فلتر الاتجاه">
          {([['all', 'الكل'], ['in', 'وارد'], ['out', 'صادر']] as const).map(([d, label]) => (
            <button key={d} type="button" onClick={() => setDirection(d)} aria-pressed={direction === d}
              className={`min-h-11 px-3 rounded-xl border text-sm font-medium transition-colors ${direction === d
                ? d === 'in' ? 'bg-success-soft border-success/40 text-success'
                  : d === 'out' ? 'bg-destructive-soft border-destructive/40 text-destructive'
                  : 'bg-muted border-border text-foreground'
                : 'border-border text-muted-foreground hover:text-foreground'}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden />
          <input
            type="text"
            placeholder="بحث..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full min-h-11 bg-muted border border-border rounded-xl pr-10 pl-4 py-2 text-sm text-foreground placeholder-muted-foreground focus:outline-none focus:border-ring focus-visible:ring-2 focus-visible:ring-ring transition-colors"
          />
        </div>
      </div>

      {filteredMovements.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground">لا توجد حركات</p>
      ) : (
        <>
          {/* Mobile: one card per movement */}
          <ul className="space-y-2 md:hidden">
            {filteredMovements.map((m) => (
              <li key={m.id} className="rounded-xl border border-border bg-surface-muted/40 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-foreground">{getMovementTypeLabel(m)}</span>
                      <DirectionBadge inOut={m.inOut} />
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground whitespace-nowrap" dir="ltr">
                      {formatDate(m.invDate)} · {formatTime(m)}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 text-base font-bold whitespace-nowrap ${m.inOut === 'in' ? 'text-success' : 'text-destructive'}`}
                    dir="ltr"
                  >
                    {formatSignedAmount(m)}
                  </span>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  <div className="flex gap-1 min-w-0">
                    <dt className="text-muted-foreground shrink-0">طريقة الدفع:</dt>
                    <dd className="text-foreground truncate">{m.paymentMethodName || '—'}</dd>
                  </div>
                  <div className="flex gap-1 min-w-0">
                    <dt className="text-muted-foreground shrink-0">المستخدم:</dt>
                    <dd className="text-foreground truncate">{m.userName || '—'}</dd>
                  </div>
                  {m.catName && (
                    <div className="flex gap-1 min-w-0">
                      <dt className="text-muted-foreground shrink-0">التصنيف:</dt>
                      <dd className="text-foreground truncate">{m.catName}</dd>
                    </div>
                  )}
                  {m.shiftName && (
                    <div className="flex gap-1 min-w-0">
                      <dt className="text-muted-foreground shrink-0">الوردية:</dt>
                      <dd className="text-foreground truncate">{m.shiftName}</dd>
                    </div>
                  )}
                  <div className="flex gap-1">
                    <dt className="text-muted-foreground shrink-0">رقم:</dt>
                    <dd className="text-foreground" dir="ltr">#{m.invId ?? m.id}</dd>
                  </div>
                </dl>
                {m.notes && <p className="mt-2 text-xs text-muted-foreground break-words">{m.notes}</p>}
              </li>
            ))}
          </ul>

          {/* Desktop: full table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border">
                  {['ID', 'النوع', 'التصنيف', 'التاريخ', 'الوقت', 'طريقة الدفع', 'الاتجاه', 'المبلغ', 'الوردية', 'المستخدم', 'ملاحظات'].map((h) => (
                    <th key={h} className="text-right py-3 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredMovements.map((m) => (
                  <tr key={m.id} className="border-b border-border/60 hover:bg-muted/50 transition-colors">
                    <td className="py-3 px-3 text-sm text-muted-foreground whitespace-nowrap" dir="ltr">#{m.invId ?? m.id}</td>
                    <td className="py-3 px-3 text-sm text-foreground font-medium whitespace-nowrap">{getMovementTypeLabel(m)}</td>
                    <td className="py-3 px-3 text-sm text-muted-foreground whitespace-nowrap">{m.catName || '—'}</td>
                    <td className="py-3 px-3 text-sm text-muted-foreground whitespace-nowrap" dir="ltr">{formatDate(m.invDate)}</td>
                    <td className="py-3 px-3 text-sm text-muted-foreground whitespace-nowrap" dir="ltr">{formatTime(m)}</td>
                    <td className="py-3 px-3 text-sm text-foreground whitespace-nowrap">{m.paymentMethodName || '—'}</td>
                    <td className="py-3 px-3"><DirectionBadge inOut={m.inOut} /></td>
                    <td className={`py-3 px-3 text-sm font-bold whitespace-nowrap ${m.inOut === 'in' ? 'text-success' : 'text-destructive'}`} dir="ltr">
                      {formatSignedAmount(m)}
                    </td>
                    <td className="py-3 px-3 text-sm text-muted-foreground whitespace-nowrap">{m.shiftName || '—'}</td>
                    <td className="py-3 px-3 text-sm text-muted-foreground whitespace-nowrap">{m.userName || '—'}</td>
                    <td className="py-3 px-3 text-sm text-muted-foreground max-w-xs truncate">{m.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Pagination */}
      {pagination.totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3 mt-5 pt-5 border-t border-border">
          <div className="text-sm text-muted-foreground">
            صفحة {pagination.page} من {pagination.totalPages} ({pagination.total} حركة)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onPageChange(pagination.page - 1)}
              disabled={pagination.page === 1}
              aria-label="الصفحة السابقة"
              className="inline-flex min-h-11 min-w-11 items-center justify-center p-2 bg-muted border border-border rounded-lg text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
            <div className="flex items-center gap-1">
              {[...Array(Math.min(5, pagination.totalPages))].map((_, i) => {
                const pageNum = i + 1;
                return (
                  <button
                    type="button"
                    key={pageNum}
                    onClick={() => onPageChange(pageNum)}
                    aria-current={pagination.page === pageNum ? 'page' : undefined}
                    className={`inline-flex min-h-11 min-w-11 items-center justify-center px-3 py-1 rounded-lg text-sm font-medium transition-colors ${
                      pagination.page === pageNum
                        ? 'bg-primary/15 text-primary border border-primary/30'
                        : 'bg-muted text-muted-foreground border border-border hover:text-foreground'
                    }`}
                  >
                    {pageNum}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => onPageChange(pagination.page + 1)}
              disabled={pagination.page === pagination.totalPages}
              aria-label="الصفحة التالية"
              className="inline-flex min-h-11 min-w-11 items-center justify-center p-2 bg-muted border border-border rounded-lg text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
