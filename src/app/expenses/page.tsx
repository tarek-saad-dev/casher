'use client';

import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  Save, Loader2, AlertTriangle, CheckCircle2,
  Banknote, CreditCard, Wallet, Receipt,
  TrendingDown, Filter, RotateCcw, Search, Zap, Edit2, Trash2, ChevronDown, MoreVertical,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import PageHeader from '@/components/shared/PageHeader';
import { useShiftOperationalGate } from '@/components/session/ShiftOperationalGateProvider';
import EditExpenseModal from '@/components/expenses/EditExpenseModal';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import ExpenseReceiptPopup from '@/components/expenses/ExpenseReceiptPopup';
import { useSession } from '@/hooks/useSession';
import EmployeeExpensePolicyPanel from '@/components/expenses/EmployeeExpensePolicyPanel';
import { getExpenseSubmissionAttempt, type ExpenseSubmissionAttempt } from '@/lib/hr/employee-withdrawal-display';
import type { ExpenseCategory, ExpenseRecord, PaymentMethod } from '@/lib/types';
import { cashMoveDeleteToastMessage, notifyEmployeeLedgerRefresh } from '@/lib/cashMoveDeleteClient';

// ═══════════════════════════════════════════════════════════
// EXPENSES PAGE — New Expense Form + History + Summary
// ═══════════════════════════════════════════════════════════

// ──── Category Group Definitions ────
const CATEGORY_GROUPS: { key: string; label: string; catNames: string[] }[] = [
  {
    key: 'ops', label: 'تشغيل',
    catNames: ['بوفيه', 'تنظيف', 'توصيل', 'كهرباء', 'مياه كارت', 'مصاريف قانونيه', 'تكاليف سحب فلوس', 'اشتراكات شهريه', 'اقساط', 'نسبة ادارة'],
  },
  {
    key: 'stock', label: 'بضاعة',
    catNames: ['بضاعة', 'بضاعة من امازون', 'بضاعة من غازي', 'بضاعة من فؤاد', 'assets'],
  },
  {
    key: 'salary', label: 'رواتب',
    catNames: ['مرتبات اليوم', 'مرتبات الصنايعية', 'مرتبات المساعدين', 'تارجت'],
  },
  {
    key: 'loans', label: 'سلف',
    catNames: ['سلف', 'سلف ( أستاذ محمد )', 'سلف (طارق)', 'سلف باسم', 'سلفة ( ذياد المساعد )', 'سلفة (يوسف الجو)', 'سلفة يوسف المساعد(خيري)', 'سلفة(خيري)', 'سلفة(زين)', 'سلفة(كريم)', 'سلفة(محمد الدمياطي)', 'سلفه ( احمد المساعد )', 'سلفه ( ذياد )', 'سلفه ( محمد )', 'سلفه ( هدى )'],
  },
  {
    key: 'transfers', label: 'تحويلات',
    catNames: ['تحويلات', 'جمعيات'],
  },
  {
    key: 'finance', label: 'تسويات',
    catNames: ['صافي الربح', 'صافي ربح', 'عجز'],
  },
];

const QUICK_PICK_NAMES = ['بوفيه', 'توصيل', 'تنظيف', 'مرتبات اليوم', 'بضاعة', 'سلف', 'كهرباء'];

// Groups that use keyword matching instead of exact names
const KEYWORD_GROUPS: { key: string; keywords: string[] }[] = [
  { key: 'loans', keywords: ['سلف', 'سلفه', 'سلفة'] },
];

// Build a fast lookup: trimmed CatName → group key
// Exact matches first, then keyword fallback
function buildGroupLookup(): Map<string, string> {
  const map = new Map<string, string>();
  for (const g of CATEGORY_GROUPS) {
    for (const name of g.catNames) {
      map.set(name.trim(), g.key);
    }
  }
  return map;
}
const GROUP_LOOKUP = buildGroupLookup();

function getCatGroupKey(catName: string): string {
  const trimmed = catName.trim();
  // Exact match first
  const exact = GROUP_LOOKUP.get(trimmed);
  if (exact) return exact;
  // Keyword match fallback
  const lower = trimmed.toLowerCase();
  for (const kg of KEYWORD_GROUPS) {
    if (kg.keywords.some(kw => lower.startsWith(kw) || lower.includes(kw))) {
      return kg.key;
    }
  }
  return '';
}

export default function ExpensesPage() {
  const { shift, activeBranch, access } = useSession();
  const canManageEmployeeExpenses = !!access && (access.isSuperAdmin ||
    (access.allowedPagePaths.includes('/admin/hr') &&
      (access.userLevel === 'admin' || access.roles.some(role=>['admin','super_admin','manager'].includes(role)))));
  const expenseAttempt = useRef<ExpenseSubmissionAttempt | null>(null);
  const expenseSubmissionBusy = useRef(false);
  const [withdrawalError,setWithdrawalError]=useState('');
  const [withdrawalMode, setWithdrawalMode] = useState<'loading' | 'ordinary' | 'blocked' | 'verified'>('loading');
  const [withdrawal, setWithdrawal] = useState<{ employeeId: number; branchId: number; categoryId: number; employeeName: string;
    productMonth?:string;productOptions?:{postingId:number;invoiceId:number;date:string;remainingMinor:number}[];
    productCapacity?:{ordinaryCapacityMinor:number;outstandingMinor:number} } | null>(null);
  const [productPostingId,setProductPostingId]=useState<number|null>(null);
  const [withdrawalRefresh,setWithdrawalRefresh]=useState(0);
  const { ensureShiftWrite } = useShiftOperationalGate();

  // ──── Lookup data ────
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);

  // ──── Category UI state ────
  const [activeGroup, setActiveGroup] = useState<string>('all');
  const [catSearch, setCatSearch] = useState('');

  // ──── Form state ────
  const [selectedCatId, setSelectedCatId] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const [paymentMethodId, setPaymentMethodId] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveSuccess, setSaveSuccess] = useState('');

  // ──── Toast ────
  const [toasts, setToasts] = useState<{ id: number; type: 'success' | 'error' | 'info'; message: string }[]>([]);
  const toastIdRef = useRef(0);
  const addToast = useCallback((type: 'success' | 'error' | 'info', message: string) => {
    const id = ++toastIdRef.current;
    setToasts(p => [...p, { id, type, message }]);
    setTimeout(() => setToasts(p => p.filter(t => t.id !== id)), 4500);
  }, []);

  // ──── Date helpers (local time, not UTC) ────
  function getLocalDateString(d: Date) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // ──── History / filter state ────
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [activeDatePreset, setActiveDatePreset] = useState<'today' | 'yesterday' | 'last7' | 'thisMonth' | 'all' | 'custom'>('today');
  const [dateFrom, setDateFrom] = useState<string>(() => getLocalDateString(new Date()));
  const [dateTo, setDateTo] = useState<string>(() => getLocalDateString(new Date()));
  const [filterCatId, setFilterCatId] = useState<string>('');
  const [filterPaymentMethodId, setFilterPaymentMethodId] = useState<string>(''); // 'all' or specific ID
  const [dateError, setDateError] = useState<string>('');
  const [showCustomRange, setShowCustomRange] = useState(false);
  const [sortByAmountDesc, setSortByAmountDesc] = useState(false); // Toggle for amount sorting

  // ──── Edit state ────
  const [editingExpense, setEditingExpense] = useState<ExpenseRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; invID: number } | null>(null);
  const [deleting, setDeleting] = useState(false);

  // ──── Receipt state ────
  const [receiptExpense, setReceiptExpense] = useState<{
    invID: number;
    invDate: string;
    invTime: string;
    CatName: string;
    GrandTolal: number;
    PaymentMethod: string | null;
    Notes: string | null;
    UserName: string | null;
  } | null>(null);

  // ──── Set page title ────
  useEffect(() => {
    document.title = 'المصروفات | نظام نقاط البيع';
  }, []);

  // ──── Load lookup data on mount ────
  useEffect(() => {
    fetch('/api/expenses/categories')
      .then(r => r.json())
      .then(d => { if (Array.isArray(d)) setCategories(d); })
      .catch(() => { });
    fetch('/api/payment-methods')
      .then(r => r.json())
      .then(d => { if (Array.isArray(d)) setPaymentMethods(d); })
      .catch(() => { });
  }, []);

  // ──── Quick date presets ────
  const applyPreset = useCallback((preset: typeof activeDatePreset) => {
    const today = new Date();
    setDateError('');
    setActiveDatePreset(preset);
    setShowCustomRange(preset === 'custom');
    switch (preset) {
      case 'today': {
        const t = getLocalDateString(today);
        setDateFrom(t); setDateTo(t); break;
      }
      case 'yesterday': {
        const y = new Date(today); y.setDate(today.getDate() - 1);
        const ys = getLocalDateString(y);
        setDateFrom(ys); setDateTo(ys); break;
      }
      case 'last7': {
        const f = new Date(today); f.setDate(today.getDate() - 6);
        setDateFrom(getLocalDateString(f)); setDateTo(getLocalDateString(today)); break;
      }
      case 'thisMonth': {
        const f = new Date(today.getFullYear(), today.getMonth(), 1);
        setDateFrom(getLocalDateString(f)); setDateTo(getLocalDateString(today)); break;
      }
      case 'all':
        setDateFrom(''); setDateTo(''); break;
      case 'custom':
        break;
    }
  }, [activeDatePreset]);

  // ──── Load expenses history ────
  const loadExpenses = useCallback(() => {
    if (dateError) return;
    setLoadingHistory(true);
    const params = new URLSearchParams();
    if (dateFrom) params.set('dateFrom', dateFrom);
    if (dateTo) params.set('dateTo', dateTo);
    if (filterCatId) params.set('catId', filterCatId);
    if (filterPaymentMethodId && filterPaymentMethodId !== 'all') {
      params.set('paymentMethodId', filterPaymentMethodId);
    }
    fetch(`/api/expenses?${params.toString()}`)
      .then(r => r.json())
      .then(d => { if (Array.isArray(d)) setExpenses(d); })
      .catch(() => { })
      .finally(() => setLoadingHistory(false));
  }, [dateFrom, dateTo, filterCatId, filterPaymentMethodId, dateError]);

  useEffect(() => { loadExpenses(); }, [loadExpenses]);

  // ──── Summary calculations ────
  // Sort expenses by amount when toggle is on
  const sortedExpenses = useMemo(() => {
    if (sortByAmountDesc) {
      return [...expenses].sort((a, b) => (b.GrandTolal || 0) - (a.GrandTolal || 0));
    }
    return expenses;
  }, [expenses, sortByAmountDesc]);

  const totalExpenses = sortedExpenses.reduce((sum, e) => sum + (e.GrandTolal || 0), 0);
  const totalCash = sortedExpenses.filter(e => e.PaymentMethod === 'كاش').reduce((sum, e) => sum + (e.GrandTolal || 0), 0);
  const totalVisa = sortedExpenses.filter(e => e.PaymentMethod === 'فيزا').reduce((sum, e) => sum + (e.GrandTolal || 0), 0);

  // ──── Handle custom date input ────
  const handleCustomFrom = (val: string) => {
    setDateFrom(val); setActiveDatePreset('custom'); setDateError('');
    if (dateTo && val > dateTo) setDateError('تاريخ البداية لا يمكن أن يكون بعد تاريخ النهاية');
  };
  const handleCustomTo = (val: string) => {
    setDateTo(val); setActiveDatePreset('custom'); setDateError('');
    if (dateFrom && val < dateFrom) setDateError('تاريخ البداية لا يمكن أن يكون بعد تاريخ النهاية');
  };

  // ──── Reset filters ────
  const handleResetFilters = useCallback(() => {
    applyPreset('today');
    setFilterCatId('');
    setFilterPaymentMethodId('');
    setDateError('');
    setShowCustomRange(false);
  }, [applyPreset]);

  // ──── Friendly period label ────
  const periodLabel = useMemo(() => {
    switch (activeDatePreset) {
      case 'today': return 'عرض مصروفات اليوم';
      case 'yesterday': return 'عرض مصروفات أمس';
      case 'last7': return 'آخر 7 أيام';
      case 'thisMonth': return 'هذا الشهر';
      case 'all': return 'عرض كل المصروفات';
      case 'custom':
        if (dateFrom && dateTo && dateFrom === dateTo) return `مصروفات ${dateFrom}`;
        if (dateFrom && dateTo) return `من ${dateFrom} إلى ${dateTo}`;
        if (dateFrom) return `من ${dateFrom}`;
        if (dateTo) return `حتى ${dateTo}`;
        return 'فترة مخصصة';
    }
  }, [activeDatePreset, dateFrom, dateTo]);

  // ──── Reset form ────
  const resetForm = useCallback(() => {
    setSelectedCatId(null);
    setAmount('');
    setNotes('');
    setSaveError('');
    setSaveSuccess('');
  }, []);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (!q.has('withdrawEmployeeId')) { setWithdrawalMode('ordinary'); return; }
    const controller = new AbortController();
    setWithdrawal(null);
    setWithdrawalError('');
    setProductPostingId(null);
    setWithdrawalMode('loading');
    const employeeId = q.get('withdrawEmployeeId'), expectedBranchId = q.get('expectedBranchId');
    if (!employeeId || !expectedBranchId || q.getAll('withdrawEmployeeId').length !== 1
      || q.getAll('expectedBranchId').length !== 1) {
      setWithdrawalMode('blocked'); return;
    }
    const query = new URLSearchParams({ employeeId, expectedBranchId });
    fetch('/api/expenses/employee-withdrawal?' + query, { cache:'no-store', signal:controller.signal })
      .then(async res => ({ok:res.ok,data:await res.json()})).then(({ok,data}) => {
        if (controller.signal.aborted) return;
        if(!ok){if(data?.code==='EMPLOYEE_EXPENSE_BLOCKED')setWithdrawalError('هذا الموظف غير مسموح له بالمصروفات');setWithdrawalMode('blocked');return;}
        if (data?.employeeId !== Number(employeeId) || data?.branchId !== Number(expectedBranchId)
          || !Number.isSafeInteger(data?.categoryId) || data.categoryId <= 0) {
          setWithdrawalMode('blocked'); return;
        }
        setSelectedCatId(data.categoryId);
        setWithdrawal(data);
        setWithdrawalMode('verified');
      }).catch(() => { if (!controller.signal.aborted) setWithdrawalMode('blocked'); });
    return () => controller.abort();
  }, [activeBranch?.branchId,withdrawalRefresh]);

  // ──── Save expense ────
  const handleSave = useCallback(async () => {
    if (expenseSubmissionBusy.current) return;
    if (withdrawalMode === 'loading' || withdrawalMode === 'blocked'
      || (withdrawal && (withdrawal.categoryId !== selectedCatId || withdrawal.branchId !== activeBranch?.branchId))) {
      setSaveError('تعذر تحديد فئة الموظف والفرع. لم يتم تسجيل مصروف.'); return;
    }
    setSaveError('');
    setSaveSuccess('');

    if (!selectedCatId) { setSaveError('يجب اختيار فئة المصروف'); return; }
    const amountNum = parseFloat(amount);
    if (!amountNum || amountNum <= 0) { setSaveError('يجب إدخال مبلغ صحيح أكبر من صفر'); return; }
    if(productPostingId!==null){
      const selected=withdrawal?.productOptions?.find(p=>p.postingId===productPostingId);
      if(!selected||Math.round(amountNum*100)>Math.min(selected.remainingMinor,withdrawal?.productCapacity?.outstandingMinor??0)){
        setSaveError('المبلغ أكبر من تارجت المنتجات المتاح لهذه الفاتورة.');return;
      }
    }else if(withdrawal?.productCapacity&&withdrawal.productCapacity.outstandingMinor>0&&Math.round(amountNum*100)>withdrawal.productCapacity.ordinaryCapacityMinor){
      setSaveError('المبلغ أكبر من الرصيد العادي المتاح. اختار تارجت المنتجات لو ده الغرض.');return;
    }
    if (!paymentMethodId) { setSaveError('يجب اختيار طريقة الدفع'); return; }
    expenseSubmissionBusy.current = true;
    setSaving(true);
    try {
      if (!(await ensureShiftWrite())) return;
      const payload = { expINID: selectedCatId, amount: amountNum, paymentMethodId, notes,
        ...(withdrawal ? { employeeWithdrawal: { employeeId: withdrawal.employeeId, expectedBranchId: withdrawal.branchId, ...(productPostingId!==null?{purpose:'product',creditPostingId:productPostingId}:{}) } } : {}) };
      const attempt = getExpenseSubmissionAttempt(expenseAttempt.current, [activeBranch?.branchId, shift?.ID, payload], () => crypto.randomUUID());
      expenseAttempt.current = attempt;
      const res = await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: attempt.key }),
      });

      if (!res.ok) {
        const data = await res.json();
        setSaveError(data.error || 'خطأ في حفظ المصروف');
        return;
      }

      const result = await res.json();
      expenseAttempt.current = null;
      let successMsg = `✅ تم تسجيل المصروف بنجاح — #${result.invID} (${result.catName}: ${result.amount} ج.م)`;
      if(result.productTargetAllocatedMinor>0)successMsg+=' — اتسجل صرف تارجت المنتجات بدون قيد أو مصروف إضافي';
      else if (result.ledgerDualWrite) {
        successMsg += ' — اتسجل المسحوب في دفتر الموظف';
      }
      setSaveSuccess(successMsg);

      // Get current date and time for receipt
      const now = new Date();
      const currentDate = now.toISOString().split('T')[0];
      const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

      // Get payment method name
      const paymentMethod = paymentMethods.find(pm => pm.ID === paymentMethodId);

      // Show receipt modal
      setReceiptExpense({
        invID: result.invID,
        invDate: currentDate,
        invTime: currentTime,
        CatName: result.catName,
        GrandTolal: result.amount,
        PaymentMethod: paymentMethod?.Name || null,
        Notes: notes || null,
        UserName: null, // Will be populated from server if needed
      });

      resetForm();
      if (withdrawal) { setSelectedCatId(withdrawal.categoryId);setWithdrawalRefresh(v=>v+1); }
      setPaymentMethodId(null);
      loadExpenses();

      // Clear success after 5s
      setTimeout(() => setSaveSuccess(''), 5000);
    } catch {
      setSaveError('خطأ في الاتصال بالخادم');
    } finally {
      expenseSubmissionBusy.current = false;
      setSaving(false);
    }
  }, [selectedCatId, amount, paymentMethodId, notes, paymentMethods, resetForm, loadExpenses, ensureShiftWrite, activeBranch?.branchId, shift?.ID, withdrawal, withdrawalMode, productPostingId]);

  // ──── Delete expense ────
  const handleDelete = useCallback(async (id: number, reason: string) => {
    setDeleting(true);
    try {
      const res = await fetch(`/api/expenses/${id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        addToast('error', data.error || 'فشل حذف المصروف');
      } else {
        addToast('success', cashMoveDeleteToastMessage(data, 'تم حذف المصروف بنجاح'));
        if (data.ledgerDeletedCount > 0) notifyEmployeeLedgerRefresh();
        loadExpenses();
      }
    } catch {
      addToast('error', 'خطأ في الاتصال بالخادم');
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  }, [loadExpenses, addToast]);

  // ──── Filtered categories by group + search ────
  const filteredCategories = useMemo(() => {
    if (withdrawal) return categories.filter(c => c.ExpINID === withdrawal.categoryId);
    let filtered = categories;

    if (activeGroup !== 'all') {
      filtered = filtered.filter(c => getCatGroupKey(c.CatName) === activeGroup);
    }

    if (catSearch.trim()) {
      const q = catSearch.trim().toLowerCase();
      filtered = filtered.filter(c => c.CatName.toLowerCase().includes(q));
    }

    return filtered;
  }, [categories, activeGroup, catSearch, withdrawal]);

  // ──── Quick pick categories (resolved from loaded data) ────
  const quickPicks = useMemo(() => {
    if (withdrawal) return [];
    return QUICK_PICK_NAMES
      .map(name => categories.find(c => c.CatName.trim() === name))
      .filter((c): c is ExpenseCategory => !!c);
  }, [categories, withdrawal]);

  // ──── Payment method icons ────
  const PAYMENT_ICONS: Record<string, React.ReactNode> = {
    'كاش': <Banknote className="w-4 h-4" />,
    'فيزا': <CreditCard className="w-4 h-4" />,
  };

  // ──── Format date ────
  const fmtDate = (d: string) => {
    try { return new Date(d).toLocaleDateString('ar-EG-u-nu-latn'); } catch { return d; }
  };

  return (
    <div className="min-h-full min-w-0 bg-background p-3 sm:p-5" dir="rtl">
      {withdrawalMode === 'blocked' && <p role="alert" className="mb-3 text-sm text-destructive">{withdrawalError || 'مش قادرين نثبت فئة الموظف في الفرع الحالي. تسجيل المصروف متوقف.'}</p>}
      {withdrawal && <p className="mb-3 text-sm">صرف مصروف على الموظف: <bdi>{withdrawal.employeeName}</bdi>. فئته محددة من الربط المالي.</p>}
      {withdrawal?.productOptions?.length ? <div className="mb-4 rounded-md border p-3 text-sm">
        <label htmlFor="employee-withdrawal-purpose" className="block font-medium mb-2">الغرض من السحب</label>
        <select id="employee-withdrawal-purpose" className="w-full rounded-md border bg-background p-2" disabled={saving}
          value={productPostingId??''} onChange={e=>setProductPostingId(e.target.value?Number(e.target.value):null)}>
          <option value="">مصروف / سحب عادي للموظف</option>
          {withdrawal.productOptions.map(p=><option key={p.postingId} value={p.postingId}>تارجت منتجات، فاتورة #{p.invoiceId} ({p.date})، متاح {(p.remainingMinor/100).toFixed(2)} ج.م</option>)}
        </select>
        <p className="mt-2 text-muted-foreground">اختيار تارجت المنتجات يربط نفس المصروف بمستحقاته، من غير مصروف أو خصم إضافي. الشهر: {withdrawal.productMonth}.</p>
      </div>:null}
      <PageHeader title="المصروفات" description="تسجيل مصروف جديد ومراجعة الحركات المسجلة" icon={<Receipt />} eyebrow="التشغيل اليومي" />
      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] xl:items-start">

      {/* ═══════════ LEFT PANEL: History + Summary ═══════════ */}
      <div className="order-2 min-w-0 overflow-hidden rounded-xl border border-border bg-card xl:order-1">
        {/* Summary Cards */}
        <div className="border-b border-border bg-card p-3 sm:p-4">
          <div className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-3">
            <div className="rounded-lg border border-border p-2 sm:p-2.5 bg-background">
              <div className="flex items-center gap-1 sm:gap-1.5 text-muted-foreground mb-1">
                <TrendingDown className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                <span className="text-[9px] sm:text-[10px] font-medium">إجمالي</span>
              </div>
              <p className="text-sm sm:text-lg font-black truncate">{totalExpenses.toLocaleString('ar-EG-u-nu-latn')} ج.م</p>
              <p className="text-[9px] sm:text-[10px] text-muted-foreground">{expenses.length} عملية</p>
            </div>
            <div className="rounded-lg border border-border p-2 sm:p-2.5 bg-background">
              <div className="flex items-center gap-1 sm:gap-1.5 text-muted-foreground mb-1">
                <Banknote className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                <span className="text-[9px] sm:text-[10px] font-medium">كاش</span>
              </div>
              <p className="text-sm sm:text-lg font-bold truncate">{totalCash.toLocaleString('ar-EG-u-nu-latn')} ج.م</p>
            </div>
            <div className="rounded-lg border border-border p-2 sm:p-2.5 bg-background">
              <div className="flex items-center gap-1 sm:gap-1.5 text-muted-foreground mb-1">
                <CreditCard className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                <span className="text-[9px] sm:text-[10px] font-medium">فيزا</span>
              </div>
              <p className="text-sm sm:text-lg font-bold truncate">{totalVisa.toLocaleString('ar-EG-u-nu-latn')} ج.م</p>
            </div>
          </div>
        </div>

        {/* ═══ Filters Bar ═══ */}
        <div className="px-2 sm:px-3 pt-2 sm:pt-2.5 pb-2 border-b border-border bg-card space-y-2 shrink-0">

          {/* Row 1: Preset buttons + category */}
          <div className="flex items-center gap-1 sm:gap-1.5 flex-wrap">
            <Filter className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-muted-foreground shrink-0" />

            {([
              { key: 'today', label: 'اليوم', fullLabel: 'اليوم' },
              { key: 'yesterday', label: 'أمس', fullLabel: 'أمس' },
              { key: 'last7', label: 'آخر 7', fullLabel: 'آخر 7 أيام' },
              { key: 'thisMonth', label: 'الشهر', fullLabel: 'هذا الشهر' },
              { key: 'all', label: 'الكل', fullLabel: 'الكل' },
            ] as const).map(({ key, label, fullLabel }) => (
              <button
                key={key}
                onClick={() => applyPreset(key)}
                className={`text-[10px] sm:text-[11px] px-2 sm:px-2.5 py-1 rounded-md border font-semibold transition-all ${activeDatePreset === key
                  ? 'border-primary bg-primary/15 text-primary shadow-sm shadow-primary/20'
                  : 'border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground hover:bg-accent'
                  }`}
                title={fullLabel}
              >
                {label}
              </button>
            ))}

            {/* Custom range toggle */}
            <button
              onClick={() => { setShowCustomRange(v => !v); if (activeDatePreset !== 'custom') setActiveDatePreset('custom'); }}
              className={`text-[10px] sm:text-[11px] px-2 sm:px-2.5 py-1 rounded-md border font-semibold transition-all flex items-center gap-1 ${activeDatePreset === 'custom'
                ? 'border-warning/60 bg-warning-soft text-warning'
                : 'border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground hover:bg-accent'
                }`}
            >
              <span className="hidden sm:inline">فترة مخصصة</span>
              <span className="sm:hidden">مخصص</span>
              <ChevronDown className={`w-3 h-3 transition-transform ${showCustomRange ? 'rotate-180' : ''}`} />
            </button>

            <div className="flex-1" />

            {/* Category filter */}
            <select
              value={filterCatId}
              onChange={(e) => setFilterCatId(e.target.value)}
              className="text-[10px] sm:text-[11px] px-1.5 sm:px-2 py-1 rounded-md border border-border bg-muted text-foreground max-w-[100px] sm:max-w-[140px] truncate"
            >
              <option value="">كل الفئات</option>
              {categories.map(c => (
                <option key={c.ExpINID} value={c.ExpINID}>{c.CatName}</option>
              ))}
            </select>

            {/* Payment Method filter */}
            <select
              value={filterPaymentMethodId}
              onChange={(e) => setFilterPaymentMethodId(e.target.value)}
              className="text-[11px] px-2 py-1 rounded-md border border-border bg-muted text-foreground max-w-[140px] truncate"
            >
              <option value="">كل وسائل الدفع</option>
              {paymentMethods.map(pm => (
                <option key={pm.ID} value={pm.ID}>{pm.Name}</option>
              ))}
            </select>

            {/* Reset */}
            <button
              onClick={handleResetFilters}
              className="text-[10px] sm:text-[11px] px-1.5 sm:px-2 py-1 rounded-md border border-border text-muted-foreground hover:bg-accent hover:text-foreground transition-all flex items-center gap-1"
              title="إعادة تعيين"
            >
              <RotateCcw className="w-3 h-3" />
              <span className="hidden sm:inline">إعادة تعيين</span>
            </button>
          </div>

          {/* Row 2: Custom date range (collapsible) */}
          {showCustomRange && (
            <div className="flex items-center gap-2 flex-wrap pt-0.5">
              <span className="text-[10px] sm:text-[11px] text-muted-foreground">من</span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => handleCustomFrom(e.target.value)}
                className="text-[10px] sm:text-[11px] px-1.5 sm:px-2 py-1 rounded-md border border-border bg-muted text-foreground"
              />
              <span className="text-[10px] sm:text-[11px] text-muted-foreground">إلى</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => handleCustomTo(e.target.value)}
                className="text-[10px] sm:text-[11px] px-1.5 sm:px-2 py-1 rounded-md border border-border bg-muted text-foreground"
              />
              {dateError && (
                <span className="text-[9px] sm:text-[10px] text-destructive flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" />{dateError}
                </span>
              )}
            </div>
          )}

          {/* Period label */}
          <div className="flex items-center justify-between">
            <p className="text-[10px] text-muted-foreground">
              <span className="text-muted-foreground font-medium">{periodLabel}</span>
            </p>
            <button
              onClick={loadExpenses}
              disabled={!!dateError}
              className="inline-flex min-h-11 min-w-11 items-center justify-center text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40 md:min-h-0 md:min-w-0"
              aria-label="تحديث قائمة المصروفات"
              title="تحديث"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Expenses List */}
        <div className="min-w-0">
          <div className="p-3">
            {loadingHistory && (
              <div className="text-center py-8 text-muted-foreground">
                <Loader2 className="w-5 h-5 mx-auto animate-spin mb-2" />
                جاري التحميل...
              </div>
            )}

            {!loadingHistory && expenses.length === 0 && (
              <div className="text-center py-12 text-muted-foreground">
                <Receipt className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <p className="text-sm font-medium">
                  {filterPaymentMethodId && filterPaymentMethodId !== 'all'
                    ? `لا توجد مصروفات بهذه الوسيلة في الفترة المحددة`
                    : 'لا توجد مصروفات'}
                </p>
                <p className="text-xs mt-1">
                  {filterPaymentMethodId && filterPaymentMethodId !== 'all'
                    ? 'جرب وسيلة دفع أخرى أو غيّر الفترة'
                    : 'سجّل مصروف جديد من النموذج على اليسار'}
                </p>
              </div>
            )}

            {/* List Header */}
            {!loadingHistory && sortedExpenses.length > 0 && (
              <div className="flex items-center justify-between mb-3 pb-2 border-b border-border/50">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-foreground">
                    {activeDatePreset === 'today' ? 'مصروفات اليوم' :
                      activeDatePreset === 'yesterday' ? 'مصروفات أمس' :
                        activeDatePreset === 'last7' ? 'آخر 7 أيام' :
                          activeDatePreset === 'thisMonth' ? 'مصروفات الشهر' : 'عرض المصروفات'}
                  </span>
                  <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded">
                    {sortedExpenses.length} عملية
                  </span>
                </div>
                <button
                  onClick={() => setSortByAmountDesc(!sortByAmountDesc)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-all ${sortByAmountDesc
                      ? 'bg-warning-soft border-warning/50 text-warning'
                      : 'bg-muted border-border text-muted-foreground hover:text-foreground'
                    }`}
                >
                  <TrendingDown className="w-3.5 h-3.5" />
                  {sortByAmountDesc ? 'الأعلى للأقل' : 'ترتيب'}
                </button>
              </div>
            )}

            {!loadingHistory && sortedExpenses.length > 0 && (
              <div className="space-y-2">
                {sortedExpenses.map((exp, index) => {
                  const rank = sortByAmountDesc ? index + 1 : null;

                  return (
                    <div
                      key={exp.ID}
                      className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-card hover:bg-accent/30 transition-colors"
                      style={{ scrollMarginTop: '10px' }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className={`flex items-center justify-center w-10 h-10 rounded-full shrink-0 ${rank === 1 ? 'bg-warning text-warning-foreground' :
                            rank === 2 ? 'bg-muted text-muted-foreground' :
                              rank === 3 ? 'bg-brand-soft text-brand-deep' :
                                'bg-destructive/10 text-destructive'
                          }`}>
                          {rank && rank <= 3 ? (
                            <span className="text-lg font-black">{rank}</span>
                          ) : (
                            <TrendingDown className="w-4 h-4" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <span className="text-sm font-bold truncate">{exp.CatName}</span>
                            <Badge variant="outline" className="text-[9px] h-4 px-1">
                              #{exp.invID}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                            <span>{fmtDate(exp.invDate)}</span>
                            {exp.UserName && (
                              <>
                                <span>·</span>
                                <span>{exp.UserName}</span>
                              </>
                            )}
                            {exp.PaymentMethod && (
                              <>
                                <span>·</span>
                                <span>{exp.PaymentMethod}</span>
                              </>
                            )}
                          </div>
                          {exp.Notes && (
                            <p className="text-[10px] text-muted-foreground mt-0.5 truncate max-w-[250px]">
                              {exp.Notes}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 mr-2">
                        <span className="text-sm font-black text-destructive">
                          {exp.GrandTolal?.toLocaleString('ar-EG-u-nu-latn')} ج.م
                        </span>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:min-h-0 md:min-w-0"
                              aria-label={`إجراءات المصروف #${exp.invID}`}
                              aria-haspopup="menu"
                            >
                              <MoreVertical className="w-4 h-4" aria-hidden />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="min-w-[180px]">
                            <DropdownMenuItem onClick={() => setEditingExpense(exp)}>
                              <Edit2 className="ms-2 h-4 w-4" aria-hidden />
                              تعديل
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              disabled={deleting}
                              onClick={() => setDeleteTarget({ id: exp.ID, invID: exp.invID })}
                              className="text-destructive focus:text-destructive"
                            >
                              <Trash2 className="ms-2 h-4 w-4" aria-hidden />
                              حذف
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ═══════════ RIGHT PANEL: New Expense Form ═══════════ */}
      <aside className="order-1 min-w-0 rounded-xl border border-border bg-card xl:order-2">
        <div className="p-3 border-b border-border bg-muted/20">
          <h2 className="text-sm font-bold flex items-center gap-2">
            <Receipt className="w-4 h-4" />
            تسجيل مصروف جديد
          </h2>
        </div>

        <div>
          <div className="p-3 space-y-3">
            {canManageEmployeeExpenses && <EmployeeExpensePolicyPanel selectedCategoryId={selectedCatId}
              verifiedEmployeeId={withdrawal?.employeeId??null}
              onPolicyChanged={employeeId=>{
                if(new URLSearchParams(window.location.search).get('withdrawEmployeeId')===String(employeeId))setWithdrawalRefresh(v=>v+1);
              }}/>} 
            {/* ──── Quick Picks ──── */}
            {quickPicks.length > 0 && (
              <div>
                <h3 className="text-[11px] font-semibold text-muted-foreground mb-1.5 flex items-center gap-1">
                  <Zap className="w-3 h-3" />
                  الأكثر استخداماً
                </h3>
                <div className="flex flex-wrap gap-1">
                  {quickPicks.map((cat) => {
                    const isSelected = selectedCatId === cat.ExpINID;
                    return (
                      <button
                        key={cat.ExpINID}
                        onClick={() => { setSelectedCatId(cat.ExpINID); setSaveError(''); }}
                        className={`
                        px-2.5 py-1 rounded-full border text-[10px] font-bold transition-all
                        ${isSelected
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-border bg-muted/40 hover:bg-accent text-foreground'
                          }
                      `}
                      >
                        {cat.CatName}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <Separator />

            {/* ──── Category Selection (Grouped) ──── */}
            <div className="space-y-2.5">
              <h3 className="text-sm font-semibold text-muted-foreground">فئة المصروف</h3>

              {/* Group tabs */}
              <div className="flex flex-wrap gap-1">
                {[{ key: 'all', label: 'الكل' }, ...CATEGORY_GROUPS].map((g) => {
                  const isActive = activeGroup === g.key;
                  return (
                    <button
                      key={g.key}
                      onClick={() => { setActiveGroup(g.key); setCatSearch(''); }}
                      className={`
                      px-2.5 py-1 rounded-md text-[11px] font-bold transition-all border
                      ${isActive
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
                        }
                    `}
                    >
                      {g.label}
                    </button>
                  );
                })}
              </div>

              {/* Search */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                <Input
                  placeholder="بحث في الفئات..."
                  value={catSearch}
                  onChange={(e) => setCatSearch(e.target.value)}
                  className="h-8 text-xs pr-8"
                />
              </div>

              {/* Filtered category buttons */}
              <div className="grid grid-cols-2 gap-1.5 max-h-[200px] overflow-y-auto">
                {filteredCategories.map((cat) => {
                  const isSelected = selectedCatId === cat.ExpINID;
                  return (
                    <button
                      key={cat.ExpINID}
                      onClick={() => { setSelectedCatId(cat.ExpINID); setSaveError(''); }}
                      className={`
                      flex items-center justify-center px-2 py-2 rounded-lg border transition-all text-xs font-bold leading-tight
                      ${isSelected
                          ? 'border-primary bg-primary/10 text-primary ring-2 ring-primary/30'
                          : 'border-border hover:border-muted-foreground/30 hover:bg-accent text-foreground'
                        }
                    `}
                    >
                      {cat.CatName}
                    </button>
                  );
                })}
              </div>

              {categories.length === 0 && (
                <p className="text-xs text-muted-foreground text-center py-3">جاري تحميل الفئات...</p>
              )}
              {categories.length > 0 && filteredCategories.length === 0 && (
                <p className="text-xs text-muted-foreground text-center py-3">لا توجد فئات مطابقة</p>
              )}
            </div>

            <Separator />

            {/* Amount */}
            <div>
              <h3 className="text-sm font-semibold text-muted-foreground mb-2">المبلغ (ج.م)</h3>
              <Input
                type="number" inputMode="decimal"
                min="0"
                step="0.01"
                placeholder="أدخل المبلغ"
                value={amount}
                onChange={(e) => { setAmount(e.target.value); setSaveError(''); }}
                className="text-lg font-bold text-center h-12"
                dir="ltr"
              />
            </div>

            <Separator />

            {/* Payment Method */}
            <div>
              <h3 className="text-sm font-semibold text-muted-foreground mb-2">طريقة الدفع</h3>
              <div className="flex flex-wrap gap-2 pb-1 sm:flex-nowrap sm:overflow-x-auto scrollbar-thin scrollbar-thumb-border scrollbar-track-transparent">
                {paymentMethods.map((m) => {
                  const isSelected = paymentMethodId === m.ID;
                  const icon = PAYMENT_ICONS[m.Name] || <Wallet className="w-4 h-4" />;
                  return (
                    <button
                      key={m.ID}
                      onClick={() => { setPaymentMethodId(m.ID); setSaveError(''); }}
                      className={`
                      flex-shrink-0 flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg border transition-all text-sm font-medium whitespace-nowrap
                      ${isSelected
                          ? 'border-primary bg-primary/10 text-primary ring-2 ring-primary/30'
                          : 'border-border hover:border-muted-foreground/30 hover:bg-accent text-muted-foreground'
                        }
                    `}
                    >
                      {icon}
                      {m.Name}
                    </button>
                  );
                })}
              </div>
            </div>

            <Separator />

            {/* Notes (optional) — collapsed until needed; stays open once filled */}
            <div>
              <button
                type="button"
                onClick={() => setShowNotes((v) => !v)}
                aria-expanded={showNotes || !!notes}
                className="flex min-h-11 items-center gap-1 text-sm font-semibold text-muted-foreground hover:text-foreground md:min-h-0"
              >
                ملاحظات (اختياري)
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showNotes || notes ? 'rotate-180' : ''}`} aria-hidden />
              </button>
              {(showNotes || notes) && (
                <Input
                  placeholder="وصف المصروف..."
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="text-sm mt-2"
                  aria-label="ملاحظات المصروف"
                />
              )}
            </div>

            {/* Error */}
            {saveError && (
              <div role="alert" className="flex items-center gap-2 text-sm text-destructive bg-destructive-soft rounded-lg p-2.5 font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                {saveError}
              </div>
            )}

            {/* Success */}
            {saveSuccess && (
              <div role="status" className="flex items-center gap-2 text-sm text-success bg-success-soft rounded-lg p-2.5 font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {saveSuccess}
              </div>
            )}

            {/* Save Button */}
            <Button
              size="lg"
              className="w-full text-base font-bold min-h-12"
              onClick={handleSave}
              disabled={saving || withdrawalMode === 'loading' || withdrawalMode === 'blocked'}
            >
              {saving ? (
                <>
                  <Loader2 className="w-5 h-5 ml-2 animate-spin" />
                  جاري الحفظ...
                </>
              ) : (
                <>
                  <Save className="w-5 h-5 ml-2" />
                  حفظ المصروف
                </>
              )}
            </Button>

            {/* Reset */}
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-muted-foreground"
              onClick={() => { resetForm(); setPaymentMethodId(null); setShowNotes(false); }}
            >
              <RotateCcw className="w-4 h-4 ml-2" />
              مسح النموذج
            </Button>
          </div>
        </div>
      </aside>
      </div>

      <ConfirmDialog
        open={!!deleteTarget}
        title={deleteTarget ? `حذف المصروف #${deleteTarget.invID}؟` : ''}
        description="سيتم حذف المصروف وتأثيره من الحسابات. هذا الإجراء لا يمكن التراجع عنه."
        confirmLabel="حذف"
        destructive
        confirming={deleting}
        reasonLabel="سبب حذف المصروف (مطلوب)"
        onConfirm={(reason) => deleteTarget && void handleDelete(deleteTarget.id, reason)}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Edit Modal */}
      {editingExpense && (
        <EditExpenseModal
          expense={editingExpense}
          categories={categories}
          paymentMethods={paymentMethods}
          onClose={() => setEditingExpense(null)}
          onSaved={() => {
            setEditingExpense(null);
            loadExpenses();
          }}
        />
      )}

      {/* Receipt Popup */}
      <ExpenseReceiptPopup
        open={!!receiptExpense}
        expense={receiptExpense}
        onClose={() => setReceiptExpense(null)}
      />

      {/* Toast notifications */}
      <div className="fixed bottom-4 start-4 z-[80] flex w-[min(20rem,calc(100vw-2rem))] flex-col gap-2" role="status" aria-live="polite" dir="rtl">
        {toasts.map(t => (
          <div key={t.id} className={`flex items-center gap-3 px-4 py-3 rounded-xl border shadow-xl text-sm font-medium
            ${t.type === 'success' ? 'bg-success-soft border-success/40 text-success' : ''}
            ${t.type === 'error'   ? 'bg-destructive-soft border-destructive/40 text-destructive' : ''}
            ${t.type === 'info'    ? 'bg-info-soft border-info/30 text-info' : ''}
          `}>
            {t.type === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
            {t.type === 'error'   && <AlertTriangle className="w-4 h-4 shrink-0" />}
            {t.type === 'info'    && <AlertTriangle className="w-4 h-4 shrink-0 text-info" />}
            <span className="flex-1">{t.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
