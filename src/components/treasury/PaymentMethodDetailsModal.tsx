'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  X, Loader2, ArrowUpRight, ArrowDownRight, Search,
  Filter, Receipt, AlertCircle, Trash2, Pencil, AlertTriangle,
} from 'lucide-react';
import type { TreasuryMovement } from '@/lib/types/treasury';
import { getMovementTypeLabel, getMovementTypeSearchText } from '@/lib/treasury';
import DeleteInvoiceDialog, { type DeleteInvoiceTarget } from '@/components/sales/DeleteInvoiceDialog';
import { cashMoveDeleteToastMessage, notifyEmployeeLedgerRefresh } from '@/lib/cashMoveDeleteClient';
import { useOperationalToast } from '@/components/session/OperationalToast';

interface Props {
  paymentMethodKey: string; // 'unassigned' for NULL PaymentMethodID, else String(paymentMethodId)
  paymentMethodName: string;
  filters: {
    newDay: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    shiftMoveId: number | null;
    userId: number | null;
  };
  onClose: () => void;
  expectedBranchId?: number;
  onBranchMismatch?: () => void;
  canDelete?: boolean; // default true — set false for cashier view
}

type DirectionFilter = 'all' | 'in' | 'out';

type CashMoveDeleteKind = 'expense' | 'income';

interface CashMoveDeleteTarget {
  kind: CashMoveDeleteKind;
  id: number;
  displayId: number;
  label: string;
}

function resolveDeleteKind(movement: TreasuryMovement): 'sales' | CashMoveDeleteKind | null {
  const raw = (movement.invType ?? '').trim();
  const label = getMovementTypeLabel(movement);

  if (raw === 'مبيعات' || raw === 'مرتجع' || raw === 'إرجاع' || label === 'مبيعات') {
    return 'sales';
  }
  if (raw === 'مصروفات' || label === 'مصروفات') {
    return 'expense';
  }
  if (raw === 'ايرادات' || raw === 'إيرادات' || label === 'إيرادات') {
    return 'income';
  }
  // Fallback by direction for unknown/transfer rows shown as expense/income
  return movement.inOut === 'out' ? 'expense' : 'income';
}

export default function PaymentMethodDetailsModal({
  paymentMethodKey,
  paymentMethodName,
  filters,
  onClose,
  canDelete = true,
  expectedBranchId,
  onBranchMismatch,
}: Props) {
  const [movements, setMovements] = useState<TreasuryMovement[]>([]);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState<string | null>(null);
  const { showToast } = useOperationalToast();
  const [search, setSearch]       = useState('');
  const [direction, setDirection] = useState<DirectionFilter>('all');
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [salesDeleteTarget, setSalesDeleteTarget] = useState<DeleteInvoiceTarget | null>(null);
  const [cashMoveDeleteTarget, setCashMoveDeleteTarget] = useState<CashMoveDeleteTarget | null>(null);
  const [cashMoveDeleteReason, setCashMoveDeleteReason] = useState('');
  const [cashMoveDeleteError, setCashMoveDeleteError] = useState('');
  const [cashMoveDeleting, setCashMoveDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const p = new URLSearchParams();
      p.set('paymentMethodKey', paymentMethodKey);
      p.set('pageSize', '500');
      if (filters.newDay !== null)     p.set('newDay',       filters.newDay.toString());
      if (filters.dateFrom)            p.set('dateFrom',     filters.dateFrom);
      if (filters.dateTo)              p.set('dateTo',       filters.dateTo);
      if (filters.shiftMoveId !== null) p.set('shiftMoveId', filters.shiftMoveId.toString());
      if (filters.userId !== null)     p.set('userId',       filters.userId.toString());

      if (expectedBranchId != null) p.set('expectedBranchId', String(expectedBranchId));
      const res = await fetch(`/api/treasury/movements?${p}`, { cache: 'no-store' });
      if (res.status === 409) onBranchMismatch?.();
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل التحميل');
      setMovements(data.movements ?? []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'خطأ غير متوقع');
    } finally {
      setLoading(false);
    }
  }, [paymentMethodKey, filters, expectedBranchId, onBranchMismatch]);

  useEffect(() => { load(); }, [load]);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  const filtered = useMemo(() => {
    let list = movements;
    if (direction !== 'all') list = list.filter(m => m.inOut === direction);
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(m =>
        (m.catName  ?? '').toLowerCase().includes(q) ||
        (m.notes    ?? '').toLowerCase().includes(q) ||
        getMovementTypeSearchText(m).includes(q) ||
        (m.userName ?? '').toLowerCase().includes(q) ||
        String(m.invId ?? '').includes(q)
      );
    }
    return list;
  }, [movements, direction, search]);

  const totalIn  = filtered.filter(m => m.inOut === 'in').reduce((s, m)  => s + m.amount, 0);
  const totalOut = filtered.filter(m => m.inOut === 'out').reduce((s, m) => s + m.amount, 0);
  const net      = totalIn - totalOut;

  const fmt = (n: number) =>
    new Intl.NumberFormat('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

  const fmtDate = (d: string) => {
    try { return new Date(d).toLocaleDateString('ar-EG-u-nu-latn'); } catch { return d; }
  };

  const handleDelete = (movement: TreasuryMovement) => {
    const kind = resolveDeleteKind(movement);
    if (!kind) return;

    if (kind === 'sales') {
      if (movement.invId == null) {
        setError('لا يمكن مسح هذه الفاتورة: رقم الفاتورة غير موجود');
        return;
      }
      setSalesDeleteTarget({ invId: movement.invId });
      return;
    }

    setCashMoveDeleteReason('');
    setCashMoveDeleteError('');
    setCashMoveDeleteTarget({
      kind,
      id: movement.id,
      displayId: movement.invId ?? movement.id,
      label: kind === 'expense' ? 'المصروف' : 'الإيراد',
    });
  };

  const closeCashMoveDelete = () => {
    if (cashMoveDeleting) return;
    setCashMoveDeleteTarget(null);
    setCashMoveDeleteReason('');
    setCashMoveDeleteError('');
  };

  const confirmCashMoveDelete = async () => {
    if (!cashMoveDeleteTarget) return;
    const reason = cashMoveDeleteReason.trim();
    if (!reason) {
      setCashMoveDeleteError(`سبب مسح ${cashMoveDeleteTarget.label} مطلوب`);
      return;
    }

    setCashMoveDeleting(true);
    setCashMoveDeleteError('');
    setDeletingId(cashMoveDeleteTarget.id);
    try {
      const endpoint = cashMoveDeleteTarget.kind === 'expense'
        ? `/api/expenses/${cashMoveDeleteTarget.id}`
        : `/api/incomes/${cashMoveDeleteTarget.id}`;
      const res = await fetch(endpoint, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        throw new Error(data.error || `فشل مسح ${cashMoveDeleteTarget.label}`);
      }
      if (typeof data.ledgerDeletedCount === 'number' && data.ledgerDeletedCount > 0) {
        notifyEmployeeLedgerRefresh();
        showToast(cashMoveDeleteToastMessage(data, 'تم حذف الحركة وحذف تأثيرها من دفتر الموظفين.'));
      }
      setCashMoveDeleteTarget(null);
      setCashMoveDeleteReason('');
      await load();
    } catch (e: unknown) {
      setCashMoveDeleteError(e instanceof Error ? e.message : 'حدث خطأ غير متوقع');
    } finally {
      setCashMoveDeleting(false);
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      dir="rtl"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />

      {/* Modal */}
      <div className="relative w-full max-w-5xl max-h-[90vh] flex flex-col bg-card border border-border rounded-2xl shadow-2xl overflow-hidden">

        {/* ── Header ── */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-warning-soft rounded-xl">
              <Receipt className="h-5 w-5 text-warning" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-foreground">
                تفاصيل عمليات {paymentMethodName}
              </h2>
              {!loading && (
                <p className="text-xs text-muted-foreground mt-0.5">
                  {filters.dateFrom && filters.dateTo && filters.dateFrom === filters.dateTo
                    ? `${fmtDate(filters.dateFrom + 'T00:00:00')} — `
                    : ''}
                  {movements.length} عملية إجمالية
                </p>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-muted rounded-lg transition-colors text-muted-foreground hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* ── Summary strip ── */}
        {!loading && !error && (
          <div className="grid grid-cols-2 gap-3 px-4 sm:grid-cols-4 sm:px-5 py-3 border-b border-border bg-muted">
            <div className="text-center">
              <p className="text-[11px] text-muted-foreground mb-0.5">إجمالي الوارد</p>
              <p className="text-sm font-bold text-success">{fmt(totalIn)} ج.م</p>
            </div>
            <div className="text-center">
              <p className="text-[11px] text-muted-foreground mb-0.5">إجمالي الصادر</p>
              <p className="text-sm font-bold text-destructive">{fmt(totalOut)} ج.م</p>
            </div>
            <div className="text-center">
              <p className="text-[11px] text-muted-foreground mb-0.5">الصافي</p>
              <p className={`text-sm font-bold ${net >= 0 ? 'text-success' : 'text-destructive'}`}>
                {fmt(net)} ج.م
              </p>
            </div>
            <div className="text-center">
              <p className="text-[11px] text-muted-foreground mb-0.5">العمليات المعروضة</p>
              <p className="text-sm font-bold text-foreground">{filtered.length}</p>
            </div>
          </div>
        )}

        {/* ── Toolbar ── */}
        <div className="flex flex-wrap items-center gap-3 px-4 sm:px-5 py-3 border-b border-border">
          {/* Search */}
          <div className="relative flex-1">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              placeholder="بحث بالتصنيف أو الوصف أو المستخدم أو رقم العملية..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full bg-muted border border-border rounded-lg pr-9 pl-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-ring"
            />
          </div>

          {/* Direction filter */}
          <div className="flex items-center gap-1 text-xs">
            <Filter className="h-3.5 w-3.5 text-muted-foreground" />
            {(['all', 'in', 'out'] as DirectionFilter[]).map(d => (
              <button key={d}
                onClick={() => setDirection(d)}
                className={`px-3 py-1.5 rounded-lg border font-medium transition-colors ${
                  direction === d
                    ? d === 'in'  ? 'bg-success-soft border-success/40 text-success'
                    : d === 'out' ? 'bg-destructive-soft border-destructive/40 text-destructive'
                    :               'bg-muted border-border text-foreground'
                    : 'border-border text-muted-foreground hover:border-muted-foreground/50'
                }`}
              >
                {d === 'all' ? 'الكل' : d === 'in' ? 'وارد' : 'صادر'}
              </button>
            ))}
          </div>
        </div>

        {/* ── Content ── */}
        <div className="flex-1 overflow-y-auto">
          {loading && (
            <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted-foreground">
              <Loader2 className="h-8 w-8 animate-spin text-warning" />
              <p className="text-sm">جاري تحميل التفاصيل...</p>
            </div>
          )}

          {!loading && error && (
            <div className="flex flex-col items-center justify-center py-20 gap-3">
              <AlertCircle className="h-8 w-8 text-destructive" />
              <p className="text-sm text-destructive">{error}</p>
            </div>
          )}

          {!loading && !error && filtered.length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted-foreground">
              <Receipt className="h-10 w-10 opacity-30" />
              <p className="text-sm">
                {movements.length === 0
                  ? `لا توجد عمليات لطريقة الدفع "${paymentMethodName}" خلال الفترة المحددة`
                  : 'لا توجد نتائج مطابقة للفلتر'}
              </p>
            </div>
          )}

          {!loading && !error && filtered.length > 0 && (
            <>
            {/* Mobile cards — table clipped amount/actions off-screen */}
            <ul className="space-y-2 p-3 md:hidden">
              {filtered.map((m) => {
                const isIn = m.inOut === 'in';
                return (
                  <li key={m.id} className="rounded-xl border border-border bg-surface-muted/40 p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${isIn ? 'bg-success-soft border-success/30 text-success' : 'bg-destructive-soft border-destructive/30 text-destructive'}`}>
                          {isIn ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                          {getMovementTypeLabel(m)} · {isIn ? 'وارد' : 'صادر'}
                        </span>
                        <p className="mt-1 text-xs text-muted-foreground whitespace-nowrap">
                          {fmtDate(m.invDate)} · {m.invTime ?? '—'} · <span dir="ltr">#{m.invId ?? m.id}</span>
                        </p>
                      </div>
                      <span className={`shrink-0 text-base font-bold whitespace-nowrap ${isIn ? 'text-success' : 'text-destructive'}`} dir="ltr">
                        {isIn ? '+' : '−'}{fmt(m.amount)} ج.م
                      </span>
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                      {m.catName && <div className="flex gap-1 min-w-0"><dt className="text-muted-foreground shrink-0">التصنيف:</dt><dd className="truncate">{m.catName}</dd></div>}
                      <div className="flex gap-1 min-w-0"><dt className="text-muted-foreground shrink-0">المستخدم:</dt><dd className="truncate">{m.userName ?? m.shiftName ?? '—'}</dd></div>
                    </dl>
                    {m.notes && <p className="mt-1.5 text-xs text-muted-foreground break-words">{m.notes}</p>}
                    {canDelete && (
                      <div className="mt-2 flex justify-end">
                        <button type="button" onClick={() => handleDelete(m)}
                          disabled={deletingId === m.id || (m.invId != null && deletingId === m.invId)}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive-soft px-3 text-xs font-medium text-destructive disabled:opacity-50">
                          <Trash2 className="h-3.5 w-3.5" /> مسح
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-muted border-b border-border text-muted-foreground">
                    <th className="px-3 py-2.5 text-right font-medium">#</th>
                    <th className="px-3 py-2.5 text-right font-medium">التاريخ</th>
                    <th className="px-3 py-2.5 text-right font-medium">الوقت</th>
                    <th className="px-3 py-2.5 text-right font-medium">النوع</th>
                    <th className="px-3 py-2.5 text-right font-medium">التصنيف</th>
                    <th className="px-3 py-2.5 text-right font-medium">الوصف</th>
                    <th className="px-3 py-2.5 text-right font-medium">المستخدم</th>
                    <th className="px-3 py-2.5 text-right font-medium text-success">وارد</th>
                    <th className="px-3 py-2.5 text-right font-medium text-destructive">صادر</th>
                    <th className="px-3 py-2.5 text-right font-medium">صافي</th>
                    {canDelete && <th className="px-3 py-2.5 text-center font-medium">إجراء</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filtered.map((m) => {
                    const isIn     = m.inOut === 'in';
                    const rowNet   = isIn ? m.amount : -m.amount;
                    return (
                      <tr key={m.id}
                        className="hover:bg-muted transition-colors"
                      >
                        <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">
                          #{m.invId}
                        </td>
                        <td className="px-3 py-2 text-foreground whitespace-nowrap">
                          {fmtDate(m.invDate)}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">
                          {m.invTime ?? '—'}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                            isIn
                              ? 'bg-success-soft border-success/30 text-success'
                              : 'bg-destructive-soft border-destructive/30 text-destructive'
                          }`}>
                            {isIn
                              ? <ArrowUpRight className="h-2.5 w-2.5" />
                              : <ArrowDownRight className="h-2.5 w-2.5" />
                            }
                            {getMovementTypeLabel(m)}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-foreground max-w-[120px] truncate">
                          {m.catName ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground max-w-[160px] truncate">
                          {m.notes ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">
                          {m.userName ?? m.shiftName ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {isIn
                            ? <span className="font-bold text-success">{fmt(m.amount)}</span>
                            : <span className="text-muted-foreground">—</span>
                          }
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {!isIn
                            ? <span className="font-bold text-destructive">{fmt(m.amount)}</span>
                            : <span className="text-muted-foreground">—</span>
                          }
                        </td>
                        <td className={`px-3 py-2 text-right font-bold whitespace-nowrap ${
                          rowNet >= 0 ? 'text-success' : 'text-destructive'
                        }`}>
                          {rowNet >= 0 ? '+' : ''}{fmt(rowNet)}
                        </td>
                        {canDelete && (
                          <td className="px-3 py-2 text-center whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                className="p-1.5 rounded-lg border border-border bg-muted text-muted-foreground cursor-default"
                                title="تعديل (قريباً)"
                                aria-label="تعديل"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDelete(m)}
                                disabled={deletingId === m.id || (m.invId != null && deletingId === m.invId)}
                                className="p-1.5 hover:bg-destructive/10 rounded-lg transition-colors text-muted-foreground hover:text-destructive disabled:opacity-50"
                                title="مسح"
                              >
                                {(deletingId === m.id || (m.invId != null && deletingId === m.invId)) ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>

                {/* Totals footer */}
                <tfoot>
                  <tr className="bg-muted border-t border-border font-bold text-sm">
                    <td colSpan={7} className="px-3 py-2.5 text-muted-foreground">الإجمالي</td>
                    <td className="px-3 py-2.5 text-right text-success">{fmt(totalIn)}</td>
                    <td className="px-3 py-2.5 text-right text-destructive">{fmt(totalOut)}</td>
                    <td className={`px-3 py-2.5 text-right ${net >= 0 ? 'text-success' : 'text-destructive'}`}>
                      {net >= 0 ? '+' : ''}{fmt(net)}
                    </td>
                    {canDelete && <td className="px-3 py-2.5"></td>}
                  </tr>
                </tfoot>
              </table>
            </div>
            </>
          )}
        </div>
      </div>

      <DeleteInvoiceDialog
        target={salesDeleteTarget}
        onClose={() => setSalesDeleteTarget(null)}
        onSuccess={async () => {
          setSalesDeleteTarget(null);
          setDeletingId(null);
          await load();
        }}
      />

      {cashMoveDeleteTarget && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4"
          dir="rtl"
        >
          <div
            className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            onClick={closeCashMoveDelete}
          />
          <div className="relative bg-card border border-border rounded-2xl p-6 max-w-md w-full shadow-2xl">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-3 bg-destructive-soft rounded-full">
                <AlertTriangle className="h-6 w-6 text-destructive" />
              </div>
              <h3 className="text-lg font-bold text-foreground">تأكيد المسح</h3>
            </div>

            <p className="text-muted-foreground mb-1">
              هل أنت متأكد من مسح {cashMoveDeleteTarget.label}{' '}
              <span className="text-foreground font-bold">#{cashMoveDeleteTarget.displayId}</span>؟
            </p>
            <p className="text-destructive text-sm mb-5">
              هذا الإجراء لا يمكن التراجع عنه.
            </p>

            <div className="mb-5">
              <label className="block text-sm font-medium text-foreground mb-1.5">
                سبب المسح <span className="text-destructive">*</span>
              </label>
              <textarea
                className="w-full bg-muted border border-border rounded-xl px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground resize-none focus:outline-none focus:border-warning/50 disabled:opacity-50"
                rows={3}
                placeholder={`اكتب سبب مسح ${cashMoveDeleteTarget.label}...`}
                value={cashMoveDeleteReason}
                onChange={(e) => {
                  setCashMoveDeleteReason(e.target.value);
                  if (cashMoveDeleteError) setCashMoveDeleteError('');
                }}
                disabled={cashMoveDeleting}
              />
              {cashMoveDeleteError && (
                <p className="text-xs text-destructive mt-1.5">{cashMoveDeleteError}</p>
              )}
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={closeCashMoveDelete}
                disabled={cashMoveDeleting}
                className="flex-1 px-4 py-2 bg-muted hover:bg-accent text-foreground rounded-xl transition-colors disabled:opacity-50"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={confirmCashMoveDelete}
                disabled={cashMoveDeleting || !cashMoveDeleteReason.trim()}
                className="flex-1 px-4 py-2 bg-destructive-soft hover:bg-destructive/10 text-destructive border border-destructive/30 rounded-xl transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {cashMoveDeleting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    جاري المسح...
                  </>
                ) : (
                  <>
                    <Trash2 className="h-4 w-4" />
                    مسح
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
