'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import PageHeader from '@/components/shared/PageHeader';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import KpiCard from '@/components/shared/KpiCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Plus, Coins, Hash, TrendingUp, RefreshCw,
  Pencil, Trash2, Search, Filter, X, Loader2,
  CheckCircle, AlertTriangle, Info, ChevronDown,
} from 'lucide-react';
import { cashMoveDeleteToastMessage, notifyEmployeeLedgerRefresh } from '@/lib/cashMoveDeleteClient';
import {
  STORE_INCOME_KIND_LABELS,
  type StoreIncomeKind,
} from '@/lib/accounting/storeIncome';

// ─── Types ───────────────────────────────────────────────────────────────────

interface Category   { ExpINID: number; CatName: string; ExpINType: string }
interface PayMethod  { PaymentID: number; PaymentMethod: string }
interface OpenShift  { ShiftMoveID: number; BranchID: number; ShiftName: string; UserName: string; NewDay: string }
type EntryMode = 'regular' | 'store';

interface IncomeItem {
  ID: number; invID: number; invDate: string; invTime: string;
  ExpINID: number; CategoryName: string;
  Amount: number; Notes: string | null;
  PaymentMethodID: number; PaymentMethod: string;
  ShiftMoveID: number; ShiftName: string | null; UserName: string | null;
}

interface Summary {
  TotalIncome: number; IncomeCount: number; AverageIncome: number;
  FirstIncomeDate: string | null; LastIncomeDate: string | null;
}

interface Toast { id: number; type: 'success' | 'error' | 'info'; message: string }

// ─── Helpers ─────────────────────────────────────────────────────────────────

const fmt = (n: number) =>
  new Intl.NumberFormat('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

const today = () => new Date().toISOString().split('T')[0];

// ─── Toast Component ─────────────────────────────────────────────────────────

function ToastList({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  return (
    <div className="fixed bottom-4 left-4 z-50 flex flex-col gap-2 w-80" dir="rtl">
      {toasts.map(t => (
        <div
          key={t.id}
          className={`flex items-center gap-3 px-4 py-3 rounded-xl border shadow-xl text-sm font-medium transition-all
            ${t.type === 'success' ? 'bg-success-soft border-success/40 text-success' : ''}
            ${t.type === 'error'   ? 'bg-destructive-soft border-destructive/40 text-destructive' : ''}
            ${t.type === 'info'    ? 'bg-card border-border text-foreground' : ''}
          `}
        >
          {t.type === 'success' && <CheckCircle className="w-4 h-4 shrink-0" />}
          {t.type === 'error'   && <AlertTriangle className="w-4 h-4 shrink-0" />}
          {t.type === 'info'    && <Info className="w-4 h-4 shrink-0" />}
          <span className="flex-1">{t.message}</span>
          <button onClick={() => dismiss(t.id)} className="opacity-60 hover:opacity-100"><X className="w-3.5 h-3.5" /></button>
        </div>
      ))}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function NewRevenuePage() {
  // Meta
  const [categories,     setCategories]     = useState<Category[]>([]);
  const [historicalDeductionCategories,setHistoricalDeductionCategories]=useState<Category[]>([]);
  const [payMethods,     setPayMethods]      = useState<PayMethod[]>([]);
  const [openShift,      setOpenShift]       = useState<OpenShift | null>(null);
  const [metaLoaded,     setMetaLoaded]      = useState(false);

  // Data
  const [items,    setItems]    = useState<IncomeItem[]>([]);
  const [summary,  setSummary]  = useState<Summary | null>(null);
  const [loading,  setLoading]  = useState(false);

  // Filters
  const [fromDate,   setFromDate]   = useState(today());
  const [toDate,     setToDate]     = useState(today());
  const [filterCat,  setFilterCat]  = useState('');
  const [filterPm,   setFilterPm]   = useState('');
  const [filterSearch, setFilterSearch] = useState('');
  const [showFilters,  setShowFilters]  = useState(false);

  // Form (add/edit)
  const [editingId,    setEditingId]    = useState<number | null>(null);
  const [formDate,     setFormDate]     = useState(today());
  const [formAmount,   setFormAmount]   = useState('');
  const [formCat,      setFormCat]      = useState('');
  const [formPm,       setFormPm]       = useState('');
  const [formNotes,    setFormNotes]    = useState('');
  const [entryMode,    setEntryMode]    = useState<EntryMode>('regular');
  const [storeIncomeKind, setStoreIncomeKind] = useState<StoreIncomeKind>('other_business_income');
  const [saving,       setSaving]       = useState(false);
  const savingRef = useRef(false);
  const createAttempt = useRef<string | null>(null);
  const [formError,    setFormError]    = useState('');
  const openBusinessDate = String(openShift?.NewDay ?? '').slice(0, 10);
  const postingDate = editingId ? formDate : (/^\d{4}-\d{2}-\d{2}$/.test(openBusinessDate) ? openBusinessDate : '');

  // Delete
  const [deleteTarget, setDeleteTarget] = useState<IncomeItem | null>(null);
  const [deleting,     setDeleting]     = useState(false);

  // Toasts
  const [toasts,   setToasts]   = useState<Toast[]>([]);
  const toastIdRef = useRef(0);

  const addToast = useCallback((type: Toast['type'], message: string) => {
    const id = ++toastIdRef.current;
    setToasts(p => [...p, { id, type, message }]);
    setTimeout(() => setToasts(p => p.filter(t => t.id !== id)), 4000);
  }, []);

  const dismissToast = useCallback((id: number) => setToasts(p => p.filter(t => t.id !== id)), []);

  // Load meta once
  useEffect(() => {
    fetch('/api/incomes/meta')
      .then(r => r.json())
      .then(d => {
        setCategories(d.categories ?? []);
        setHistoricalDeductionCategories(d.historicalDeductionCategories ?? []);
        setPayMethods(d.paymentMethods ?? []);
        setOpenShift(d.openShift ?? null);
        setMetaLoaded(true);
      })
      .catch(() => setMetaLoaded(true));
  }, []);

  // Load data
  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ fromDate, toDate });
      if (filterCat)    params.set('expInId',         filterCat);
      if (filterPm)     params.set('paymentMethodId', filterPm);
      if (filterSearch) params.set('search',          filterSearch);
      const res  = await fetch(`/api/incomes?${params}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setItems(data.items   ?? []);
      setSummary(data.summary ?? null);
    } catch (e) {
      addToast('error', e instanceof Error ? e.message : 'خطأ في تحميل البيانات');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, filterCat, filterPm, filterSearch, addToast]);

  useEffect(() => { if (metaLoaded) loadData(); }, [metaLoaded, loadData]);

  // Reset form
  const resetForm = () => {
    createAttempt.current = null;
    setEditingId(null);
    setFormDate(today());
    setFormAmount('');
    setFormCat('');
    setFormPm('');
    setFormNotes('');
    setEntryMode('regular');
    setStoreIncomeKind('other_business_income');
    setFormError('');
  };

  // Fill form for edit
  const startEdit = (item: IncomeItem) => {
    if(item.CategoryName.trim()==='معادلة'){addToast('error','معادلة تاريخية — للمراجعة فقط');return;}
    setEditingId(item.ID);
    setFormDate(item.invDate?.split('T')[0] ?? today());
    setFormAmount(String(item.Amount));
    setFormCat(String(item.ExpINID));
    setFormPm(String(item.PaymentMethodID));
    setFormNotes(item.Notes ?? '');
    setEntryMode('regular');
    setFormError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Save (add or edit)
  const handleSave = async () => {
    if (savingRef.current) return;
    setFormError('');
    if (!postingDate)           return setFormError(editingId ? 'التاريخ مطلوب' : 'تعذر تحديد يوم الوردية المفتوحة، حدّث الصفحة أولاً');
    if (!formAmount || Number(formAmount) <= 0) return setFormError('القيمة يجب أن تكون أكبر من صفر');
    if (entryMode === 'regular' && !formCat) return setFormError('يجب اختيار التصنيف');
    if (!formPm)                return setFormError('يجب اختيار طريقة الدفع');
    if (!editingId && (!openShift || !Number.isSafeInteger(openShift.BranchID) || !Number.isSafeInteger(openShift.ShiftMoveID))) {
      return setFormError('تعذر تحديد الفرع والوردية، حدّث الصفحة أولاً');
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const isStoreCreate = !editingId && entryMode === 'store';
      const payload = isStoreCreate
        ? {
            invDate: postingDate,
            amount: Number(formAmount),
            paymentMethodId: Number(formPm),
            notes: formNotes.trim() || STORE_INCOME_KIND_LABELS[storeIncomeKind],
            storeIncomeKind,
          }
        : {
            invDate: postingDate,
            amount: Number(formAmount),
            expInId: Number(formCat),
            paymentMethodId: Number(formPm),
            notes: formNotes.trim() || null,
          };

      const url    = editingId ? `/api/incomes/${editingId}` : '/api/incomes';
      const method = editingId ? 'PATCH' : 'POST';
      // An ambiguous save keeps its original request identity even if the
      // operator edits the inputs. Only a successful reset or an explicit
      // new receipt after review starts another identity.
      let requestPayload: Record<string, unknown> = payload;
      if (!editingId) {
        if (!createAttempt.current) createAttempt.current = crypto.randomUUID();
        requestPayload = { ...payload, idempotencyKey:createAttempt.current,
          expectedBranchId:openShift?.BranchID, expectedShiftMoveId:openShift?.ShiftMoveID };
      }
      const res    = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requestPayload) });
      const data   = await res.json();
      if (!res.ok) {
        setFormError(data.error || 'خطأ في الحفظ');
      } else {
        const ledgerNote = data.ledgerDualWrite
          ? ' وتم تحديث دفتر الموظفين'
          : '';
        const dupNote = data.duplicate || data.data?.duplicate ? ' (موجود مسبقاً)' : '';
        addToast(
          'success',
          editingId
            ? `تم تعديل الإيراد بنجاح${ledgerNote}`
            : `تم حفظ الإيراد بنجاح${ledgerNote}${dupNote}`,
        );
        resetForm();
        await loadData();
      }
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'خطأ في الحفظ');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // Delete
  const handleDelete = async (reason: string) => {
    if (!deleteTarget || deleteTarget.CategoryName.trim()==='معادلة') return;
    if (!reason.trim()) {
      addToast('error', 'يجب إدخال سبب للحذف');
      return;
    }
    setDeleting(true);
    try {
      const res  = await fetch(`/api/incomes/${deleteTarget.ID}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        addToast('error', data.error || 'فشل حذف الإيراد');
      } else {
        addToast('success', cashMoveDeleteToastMessage(data, 'تم حذف الإيراد بنجاح'));
        if (data.ledgerDeletedCount > 0) notifyEmployeeLedgerRefresh();
        setDeleteTarget(null);
        await loadData();
      }
    } catch (e) {
      addToast('error', e instanceof Error ? e.message : 'خطأ في الحذف');
    } finally {
      setDeleting(false);
    }
  };

  const clearFilters = () => {
    setFilterCat('');
    setFilterPm('');
    setFilterSearch('');
  };

  const hasActiveFilters = filterCat || filterPm || filterSearch;

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto" dir="rtl">
      <ToastList toasts={toasts} dismiss={dismissToast} />
      <ConfirmDialog
        open={!!deleteTarget}
        title="تأكيد الحذف"
        description={deleteTarget
          ? `سيتم حذف الإيراد التالي نهائياً ولا يمكن التراجع: المبلغ: ${fmt(deleteTarget.Amount)} ج.م · التصنيف: ${deleteTarget.CategoryName} · التاريخ: ${deleteTarget.invDate}${deleteTarget.Notes ? ` · البيان: ${deleteTarget.Notes}` : ''}`
          : undefined}
        confirmLabel="حذف"
        destructive
        confirming={deleting}
        reasonLabel="سبب حذف الإيراد (مطلوب):"
        onConfirm={(reason) => void handleDelete(reason)}
        onCancel={() => setDeleteTarget(null)}
      />

      <PageHeader
        title="إدارة الإيرادات"
        description="إضافة وتعديل وعرض الإيرادات غير المرتبطة بفواتير البيع"
      />

      {/* Open Shift Warning */}
      {metaLoaded && !openShift && (
        <div className="mb-4 flex items-center gap-3 px-4 py-3 rounded-xl border border-warning/30 bg-warning-soft text-warning text-sm">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          لا توجد وردية مفتوحة — لن تتمكن من تسجيل إيراد جديد حتى يتم فتح وردية.
        </div>
      )}
      {openShift && (
        <div className="mb-4 flex items-center gap-3 px-4 py-3 rounded-xl border border-success/20 bg-success-soft text-success text-xs">
          <CheckCircle className="w-4 h-4 shrink-0" />
          <span>الوردية المفتوحة: <strong>{openShift.ShiftName}</strong> — {openShift.UserName} — يوم {openShift.NewDay}</span>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <KpiCard
          title="إجمالي الإيرادات"
          value={summary ? `${fmt(summary.TotalIncome)} ج.م` : '—'}
          icon={<Coins className="w-5 h-5" />}
          variant="primary"
        />
        <KpiCard
          title="عدد العمليات"
          value={summary?.IncomeCount ?? '—'}
          icon={<Hash className="w-5 h-5" />}
        />
        <KpiCard
          title="متوسط القيمة"
          value={summary ? `${fmt(summary.AverageIncome)} ج.م` : '—'}
          icon={<TrendingUp className="w-5 h-5" />}
          variant="success"
        />
        <KpiCard
          title="آخر تحديث"
          value={new Date().toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' })}
          icon={<RefreshCw className="w-5 h-5" />}
        />
      </div>

      {/* ── Form ── */}
      <div className="bg-muted border border-border rounded-2xl p-5 mb-6">
        <h2 className="text-sm font-bold text-foreground mb-4 flex items-center gap-2">
          {editingId ? <Pencil className="w-4 h-4 text-warning" /> : <Plus className="w-4 h-4 text-success" />}
          {editingId ? `تعديل إيراد #${editingId}` : 'إضافة إيراد جديد'}
        </h2>
        {!editingId && (
          <div className="mb-4 space-y-3">
            <Label className="text-xs text-muted-foreground">نوع التسجيل</Label>
            <div className="grid grid-cols-2 gap-2 max-w-md">
              <button
                type="button"
                onClick={() => setEntryMode('regular')}
                className={`rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
                  entryMode === 'regular'
                    ? 'border-success/40 bg-success-soft text-success'
                    : 'border-border bg-card text-muted-foreground'
                }`}
              >
                إيراد عادي
              </button>
              <button
                type="button"
                onClick={() => { setEntryMode('store'); setFormCat(''); }}
                className={`rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
                  entryMode === 'store'
                    ? 'border-info/40 bg-info-soft text-info'
                    : 'border-border bg-card text-muted-foreground'
                }`}
              >
                إيراد للمحل
              </button>
            </div>
            {entryMode === 'store' && (
              <div className="rounded-xl border border-info/20 bg-info-soft p-3 space-y-2 max-w-xl">
                <p className="text-xs text-muted-foreground">بدون ربط بموظف — يزيد خزينة الفرع مباشرة</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(['other_business_income', 'non_revenue_cash_in'] as StoreIncomeKind[]).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setStoreIncomeKind(kind)}
                      className={`rounded-lg border px-3 py-2 text-right text-sm ${
                        storeIncomeKind === kind
                          ? 'border-info/50 bg-info-soft text-foreground'
                          : 'border-border bg-card text-muted-foreground'
                      }`}
                    >
                      <span className="block font-medium">{STORE_INCOME_KIND_LABELS[kind]}</span>
                      <span className="block text-[11px] opacity-80 mt-0.5">
                        {kind === 'other_business_income'
                          ? 'يؤثر على صافي الربح وتقرير الشركاء'
                          : 'تحصيل غير ربحي — خزينة فقط'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* Date */}
          <div className="space-y-1.5">
            <Label htmlFor="form-date" className="text-xs text-muted-foreground">التاريخ *</Label>
            <Input id="form-date" type="date" value={postingDate} readOnly={!editingId}
              onChange={e => { if (editingId) setFormDate(e.target.value); }}
              className="bg-card border-border text-foreground" dir="ltr" />
            {!editingId && <p className="text-xs text-muted-foreground">يتم تسجيل الإيراد بتاريخ يوم الوردية المفتوحة تلقائيًا.</p>}
          </div>

          {/* Amount */}
          <div className="space-y-1.5">
            <Label htmlFor="form-amount" className="text-xs text-muted-foreground">القيمة (ج.م) *</Label>
            <Input id="form-amount" type="number" inputMode="decimal" min="0.01" step="0.01"
              placeholder="0.00" value={formAmount}
              onChange={e => setFormAmount(e.target.value)}
              className="bg-card border-border text-foreground" dir="ltr" />
          </div>

          {/* Category — hidden for new store income (server resolves category) */}
          {(editingId || entryMode === 'regular') && (
          <div className="space-y-1.5">
            <Label htmlFor="form-cat" className="text-xs text-muted-foreground">التصنيف *</Label>
            <div className="relative">
              <select id="form-cat" value={formCat}
                onChange={e => setFormCat(e.target.value)}
                className="w-full h-10 rounded-md border border-border bg-card text-foreground px-3 text-sm appearance-none focus:outline-none focus:ring-1 focus:ring-warning/50"
              >
                <option value="">— اختر التصنيف —</option>
                {categories.map(c => (
                  <option key={c.ExpINID} value={c.ExpINID}>{c.CatName}</option>
                ))}
              </select>
              <ChevronDown className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
            </div>
          </div>
          )}

          {/* Payment Method */}
          <div className="space-y-1.5">
            <Label htmlFor="form-pm" className="text-xs text-muted-foreground">طريقة الدفع *</Label>
            <div className="relative">
              <select id="form-pm" value={formPm}
                onChange={e => setFormPm(e.target.value)}
                className="w-full h-10 rounded-md border border-border bg-card text-foreground px-3 text-sm appearance-none focus:outline-none focus:ring-1 focus:ring-warning/50"
              >
                <option value="">— اختر طريقة الدفع —</option>
                {payMethods.map(p => (
                  <option key={p.PaymentID} value={p.PaymentID}>{p.PaymentMethod}</option>
                ))}
              </select>
              <ChevronDown className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
            </div>
          </div>

          {/* Notes */}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="form-notes" className="text-xs text-muted-foreground">البيان / الملاحظات</Label>
            <Input id="form-notes" type="text" placeholder="وصف الإيراد..."
              value={formNotes} onChange={e => setFormNotes(e.target.value)}
              className="bg-card border-border text-foreground" />
          </div>
        </div>

        {formError && (
          <div className="mt-3 flex items-center gap-2 text-sm text-destructive bg-destructive-soft border border-destructive/20 rounded-lg px-3 py-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {formError}
          </div>
        )}

        <div className="flex items-center gap-3 mt-5 pt-4 border-t border-border" dir="ltr">
          {!editingId && !saving && formError && createAttempt.current && (
            <Button variant="outline" onClick={resetForm} className="border-border text-muted-foreground">
              بدء تسجيل جديد بعد مراجعة السجل
            </Button>
          )}
          {editingId && (
            <Button variant="outline" onClick={resetForm} className="border-border text-muted-foreground">
              <X className="w-4 h-4 ml-1" /> إلغاء التعديل
            </Button>
          )}
          <Button onClick={handleSave} disabled={saving || (!openShift && !editingId)}
            className={`gap-2 ${editingId ? 'bg-warning text-warning-foreground hover:bg-warning/90' : 'bg-success text-success-foreground hover:bg-success/90'}`}>
            {saving
              ? <><Loader2 className="w-4 h-4 animate-spin" /> جاري الحفظ...</>
              : editingId
                ? <><Pencil className="w-4 h-4" /> حفظ التعديل</>
                : <><Plus className="w-4 h-4" /> حفظ الإيراد</>
            }
          </Button>
        </div>
      </div>

      {/* ── Filters + Table ── */}
      <div className="bg-muted border border-border rounded-2xl overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-border">
          <h2 className="text-sm font-bold text-foreground">سجل الإيرادات</h2>
          <div className="flex items-center gap-2">
            {hasActiveFilters && (
              <button onClick={clearFilters}
                className="flex items-center gap-1 text-xs text-destructive hover:text-destructive px-2 py-1 rounded border border-destructive/20 hover:border-destructive/40 transition-colors">
                <X className="w-3 h-3" /> مسح الفلاتر
              </button>
            )}
            <button onClick={() => setShowFilters(v => !v)}
              className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border transition-colors
                ${showFilters ? 'border-warning/40 bg-warning-soft text-warning' : 'border-border text-muted-foreground hover:border-muted-foreground/50'}`}>
              <Filter className="w-3.5 h-3.5" />
              فلترة
              {hasActiveFilters && <span className="bg-warning text-warning-foreground rounded-full px-1.5 py-0 text-[10px] font-bold">!</span>}
            </button>
            <button onClick={loadData} disabled={loading}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-border text-muted-foreground hover:border-muted-foreground/50 transition-colors disabled:opacity-50">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              تحديث
            </button>
          </div>
        </div>

        {/* Filter Panel */}
        {showFilters && (
          <div className="px-5 py-4 border-b border-border bg-muted">
            <div className="grid grid-cols-1 min-[420px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] text-muted-foreground">من تاريخ</label>
                <Input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)}
                  className="h-11 text-base sm:h-8 sm:text-xs bg-card border-border" dir="ltr" />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-muted-foreground">إلى تاريخ</label>
                <Input type="date" value={toDate} onChange={e => setToDate(e.target.value)}
                  className="h-11 text-base sm:h-8 sm:text-xs bg-card border-border" dir="ltr" />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-muted-foreground">التصنيف</label>
                <select value={filterCat} onChange={e => setFilterCat(e.target.value)}
                  className="h-11 w-full rounded-md sm:h-8 border border-border bg-card text-foreground px-2 text-xs appearance-none focus:outline-none">
                  <option value="">الكل</option>
                  {[...categories,...historicalDeductionCategories].map(c => <option key={c.ExpINID} value={c.ExpINID}>{c.CatName.trim()==='معادلة'?'معادلة تاريخية — للمراجعة فقط':c.CatName}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-muted-foreground">طريقة الدفع</label>
                <select value={filterPm} onChange={e => setFilterPm(e.target.value)}
                  className="h-11 w-full rounded-md sm:h-8 border border-border bg-card text-foreground px-2 text-xs appearance-none focus:outline-none">
                  <option value="">الكل</option>
                  {payMethods.map(p => <option key={p.PaymentID} value={p.PaymentID}>{p.PaymentMethod}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-muted-foreground">بحث في البيان</label>
                <div className="relative">
                  <Search className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 text-muted-foreground" />
                  <Input value={filterSearch} onChange={e => setFilterSearch(e.target.value)}
                    placeholder="بحث..." className="h-11 text-base sm:h-8 sm:text-xs bg-card border-border pr-7" />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Table */}
        <div className="overflow-x-auto">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground gap-3">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-sm">جاري التحميل...</span>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
              <Coins className="w-10 h-10 mb-3 opacity-40" />
              <p className="text-sm">لا توجد إيرادات في الفترة المحددة</p>
            </div>
          ) : (
            <table className="w-full text-sm" dir="rtl">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="px-4 py-3 text-right font-medium">#</th>
                  <th className="px-4 py-3 text-right font-medium">التاريخ</th>
                  <th className="px-4 py-3 text-right font-medium">التصنيف</th>
                  <th className="px-4 py-3 text-right font-medium">المبلغ</th>
                  <th className="px-4 py-3 text-right font-medium">طريقة الدفع</th>
                  <th className="px-4 py-3 text-right font-medium">البيان</th>
                  <th className="px-4 py-3 text-right font-medium">الوردية</th>
                  <th className="px-4 py-3 text-center font-medium">إجراءات</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item, idx) => (
                  <tr key={item.ID}
                    className={`border-b border-border hover:bg-muted transition-colors
                      ${editingId === item.ID ? 'bg-warning-soft border-r-2 border-r-warning/50' : ''}`}>
                    <td className="px-4 py-3 text-muted-foreground text-xs">{idx + 1}</td>
                    <td className="px-4 py-3 text-foreground whitespace-nowrap text-xs">{item.invDate?.split('T')[0]}</td>
                    <td className="px-4 py-3">
                      <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-medium bg-warning-soft text-warning border border-warning/20">
                        {item.CategoryName.trim()==='معادلة'?'معادلة تاريخية — للمراجعة فقط':item.CategoryName}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-bold text-success whitespace-nowrap">{fmt(item.Amount)} <span className="text-[11px] font-normal text-muted-foreground">ج.م</span></td>
                    <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">{item.PaymentMethod}</td>
                    <td className="px-4 py-3 text-muted-foreground text-xs max-w-[160px] truncate">{item.Notes ?? '—'}</td>
                    <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">{item.UserName ?? '—'}</td>
                    <td className="px-4 py-3">
                      {item.CategoryName.trim()==='معادلة' ? <span className="text-xs text-muted-foreground">للمراجعة فقط</span> : <div className="flex items-center justify-center gap-1.5">
                        <button onClick={() => startEdit(item)}
                          className="inline-flex min-h-11 min-w-11 items-center justify-center md:min-h-0 md:min-w-0 p-1.5 rounded-lg border border-border text-muted-foreground hover:border-warning/40 hover:text-warning transition-colors">
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button onClick={() => setDeleteTarget(item)}
                          className="inline-flex min-h-11 min-w-11 items-center justify-center md:min-h-0 md:min-w-0 p-1.5 rounded-lg border border-border text-muted-foreground hover:border-destructive/40 hover:text-destructive transition-colors">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>}
                    </td>
                  </tr>
                ))}
              </tbody>
              {/* Totals row */}
              {summary && (
                <tfoot>
                  <tr className="border-t-2 border-border bg-muted">
                    <td colSpan={3} className="px-4 py-3 text-xs font-bold text-muted-foreground">
                      الإجمالي ({summary.IncomeCount} عملية)
                    </td>
                    <td className="px-4 py-3 font-bold text-success text-base whitespace-nowrap">
                      {fmt(summary.TotalIncome)} <span className="text-xs font-normal text-muted-foreground">ج.م</span>
                    </td>
                    <td colSpan={4} />
                  </tr>
                </tfoot>
              )}
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
