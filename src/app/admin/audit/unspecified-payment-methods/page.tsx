'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  AlertTriangle, CreditCard, Download, FileQuestion,
  Loader2, RefreshCw, Save, Search, ShieldAlert, TrendingUp,
  Wallet, X, CheckSquare, ChevronLeft, ChevronRight,
  BarChart3, FileSpreadsheet, Filter,
} from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import KpiCard from '@/components/shared/KpiCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

interface Transaction {
  ID: number; invID: number; invDate: string; invTime: string;
  invType: 'ايرادات' | 'مصروفات'; CategoryName: string | null;
  GrandTolal: number; Notes: string | null; UserName: string | null;
  possibleCause: string; causeConfidence: 'high' | 'medium' | 'low';
}

interface SummaryStats {
  totalCount: number; totalRevenueCount: number; totalExpenseCount: number;
  totalRevenueAmount: number; totalExpenseAmount: number; totalAmount: number;
  percentageOfAllTransactions: number;
}

interface PaymentMethod { ID: number; Name: string; }
interface Category { ExpINID: number; CatName: string; ExpINType: string; }

function ConfidenceBadge({ confidence }: { confidence: 'high' | 'medium' | 'low' }) {
  const styles = { high: 'bg-success-soft text-success', medium: 'bg-warning-soft text-warning', low: 'bg-muted-foreground/10 text-muted-foreground' };
  const labels = { high: 'مرتفع', medium: 'متوسط', low: 'منخفض' };
  return <Badge variant="outline" className={cn('text-xs', styles[confidence])}>{labels[confidence]}</Badge>;
}

function TypeBadge({ type }: { type: 'ايرادات' | 'مصروفات' }) {
  const styles = { ايرادات: 'bg-success-soft text-success', مصروفات: 'bg-destructive-soft text-destructive' };
  return <Badge variant="outline" className={cn('text-xs font-medium', styles[type])}>{type}</Badge>;
}

export default function UnspecifiedPaymentMethodsPage() {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [summary, setSummary] = useState<SummaryStats | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [filters, setFilters] = useState({ type: '', fromDate: '', toDate: '', categoryId: '', search: '' });
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [selectAll, setSelectAll] = useState(false);
  const [bulkPaymentMethodId, setBulkPaymentMethodId] = useState<string>('');
  const [updating, setUpdating] = useState(false);
  const [updateSuccess, setUpdateSuccess] = useState<string | null>(null);
  const [showDiagnostic, setShowDiagnostic] = useState(false);
  const [diagnosticData, setDiagnosticData] = useState<any>(null);
  const [loadingDiagnostic, setLoadingDiagnostic] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description?: string;
    confirmLabel?: string;
    destructive?: boolean;
    reasonLabel?: string;
    onCancel?: () => void;
    run: (reason: string) => void | Promise<void>;
  } | null>(null);
  const [confirmingAction, setConfirmingAction] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', page.toString());
      params.set('limit', limit.toString());
      params.set('includeOnly', 'true');
      if (filters.type) params.set('type', filters.type);
      if (filters.fromDate) params.set('fromDate', filters.fromDate);
      if (filters.toDate) params.set('toDate', filters.toDate);
      if (filters.categoryId) params.set('categoryId', filters.categoryId);
      if (filters.search) params.set('search', filters.search);
      const response = await fetch(`/api/audit/unspecified-payment-methods?${params.toString()}`);
      if (!response.ok) throw new Error('فشل في تحميل البيانات');
      const data = await response.json();
      setTransactions(data.transactions);
      setSummary(data.summary);
      setTotalPages(data.pagination.totalPages);
      setTotalCount(data.pagination.total);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [page, limit, filters]);

  useEffect(() => {
    const loadLookups = async () => {
      try {
        const [pmRes, catRes] = await Promise.all([
          fetch('/api/payment-methods'),
          fetch('/api/finance/categories'),
        ]);
        if (pmRes.ok) setPaymentMethods(await pmRes.json());
        if (catRes.ok) setCategories(await catRes.json());
      } catch {}
    };
    loadLookups();
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const toggleSelect = (id: number) => {
    const newSet = new Set(selectedIds);
    newSet.has(id) ? newSet.delete(id) : newSet.add(id);
    setSelectedIds(newSet);
    setSelectAll(newSet.size === transactions.length);
  };

  const toggleSelectAll = () => {
    if (selectAll) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(transactions.map(t => t.ID)));
    }
    setSelectAll(!selectAll);
  };

  const handleBulkUpdate = async () => {
    if (!bulkPaymentMethodId || selectedIds.size === 0) return;
    setUpdating(true);
    setUpdateSuccess(null);
    try {
      const response = await fetch('/api/audit/unspecified-payment-methods/bulk-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: Array.from(selectedIds), paymentMethodId: parseInt(bulkPaymentMethodId), reason: 'تم التصحيح من لوحة التحكم' }),
      });
      if (!response.ok) throw new Error('فشل في التحديث');
      const result = await response.json();
      setUpdateSuccess(`تم تحديث ${result.updatedCount} معاملة`);
      setSelectedIds(new Set());
      setSelectAll(false);
      loadData();
      setTimeout(() => setUpdateSuccess(null), 5000);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUpdating(false);
    }
  };

  // Fix ALL unspecified to Cash
  const handleFixAllToCash = () => {
    setPendingConfirm({
      title: 'هل أنت متأكد؟',
      description: `سيتم تحديث جميع المعاملات غير المحددة (${summary?.totalCount || 0}) إلى طريقة الدفع "كاش".`,
      run: async () => {

    setUpdating(true);
    setUpdateSuccess(null);
    setError(null);
    
    try {
      const response = await fetch('/api/audit/unspecified-payment-methods/fix-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'تحويل جميع المعاملات إلى كاش - يوميات الموظفين' }),
      });
      
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || 'فشل في التحديث');
      }
      
      const result = await response.json();
      setUpdateSuccess(`تم تحديث ${result.updatedCount} معاملة إلى "كاش" بنجاح`);
      setSelectedIds(new Set());
      setSelectAll(false);
      loadData();
      setTimeout(() => setUpdateSuccess(null), 5000);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUpdating(false);
    }
      },
    });
  };

  const handleSingleUpdate = async (id: number, paymentMethodId: number) => {
    setUpdating(true);
    try {
      await fetch('/api/audit/unspecified-payment-methods/bulk-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, paymentMethodId, reason: 'تم التصحيح يدوياً' }),
      });
      loadData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUpdating(false);
    }
  };

  const exportToCSV = () => {
    const headers = ['ID', 'Date', 'Type', 'Amount', 'Category', 'Description', 'Created By', 'Possible Cause'];
    const rows = transactions.map(t => [t.ID, t.invDate, t.invType, t.GrandTolal, t.CategoryName, t.Notes || '', t.UserName || '', t.possibleCause]);
    const csv = [headers.join(','), ...rows.map(r => r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))].join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `unspecified-payments-${new Date().toISOString().split('T')[0]}.csv`;
    link.click();
  };

  const loadDiagnosticReport = async () => {
    setLoadingDiagnostic(true);
    try {
      const response = await fetch('/api/audit/diagnostic-report');
      if (!response.ok) throw new Error('فشل في تحميل التقرير');
      setDiagnosticData(await response.json());
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoadingDiagnostic(false);
    }
  };

  const resetFilters = () => {
    setFilters({ type: '', fromDate: '', toDate: '', categoryId: '', search: '' });
    setPage(1);
  };

  return (
    <div className="min-h-full bg-background p-4 md:p-6" dir="rtl">
      <ConfirmDialog
        open={!!pendingConfirm}
        title={pendingConfirm?.title ?? ''}
        description={pendingConfirm?.description}
        confirmLabel={pendingConfirm?.confirmLabel}
        destructive={pendingConfirm?.destructive}
        reasonLabel={pendingConfirm?.reasonLabel}
        confirming={confirmingAction}
        onCancel={() => { pendingConfirm?.onCancel?.(); setPendingConfirm(null); }}
        onConfirm={(reason) => {
          if (!pendingConfirm || confirmingAction) return;
          const action = pendingConfirm;
          setConfirmingAction(true);
          void (async () => {
            try { await action.run(reason); }
            finally {
              setConfirmingAction(false);
              setPendingConfirm((cur) => (cur === action ? null : cur));
            }
          })();
        }}
      />
      <PageHeader title="طرق الدفع غير المحددة" description="تدقيق وتصحيح المعاملات بدون طريقة دفع">
        <div className="flex items-center gap-2">
          {summary && summary.totalCount > 0 && (
            <Button 
              variant="default" 
              size="sm" 
              onClick={handleFixAllToCash}
              disabled={updating}
              className="bg-success hover:bg-success/90 text-success-foreground"
            >
              {updating ? <Loader2 className="w-4 h-4 ml-2 animate-spin" /> : <CheckSquare className="w-4 h-4 ml-2" />}
              تحويل الكل لكاش
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => { setShowDiagnostic(true); loadDiagnosticReport(); }} className="border-border text-foreground hover:bg-muted">
            <FileQuestion className="w-4 h-4 ml-2" />تقرير التحليل
          </Button>
          <Button variant="outline" size="sm" onClick={exportToCSV} className="border-border text-foreground hover:bg-muted">
            <FileSpreadsheet className="w-4 h-4 ml-2" />تصدير
          </Button>
          <Button variant="outline" size="sm" onClick={loadData} className="border-border text-foreground hover:bg-muted">
            <RefreshCw className={cn('w-4 h-4 ml-2', loading && 'animate-spin')} />تحديث
          </Button>
        </div>
      </PageHeader>

      {error && (
        <div className="mb-6 p-4 rounded-xl bg-destructive-soft border border-destructive/20 flex items-center gap-3">
          <ShieldAlert className="w-5 h-5 text-destructive" />
          <p className="text-destructive text-sm">{error}</p>
          <Button variant="ghost" size="sm" onClick={() => setError(null)} className="mr-auto text-destructive"><X className="w-4 h-4" /></Button>
        </div>
      )}

      {updateSuccess && (
        <div className="mb-6 p-4 rounded-xl bg-success-soft border border-success/20 flex items-center gap-3">
          <CheckSquare className="w-5 h-5 text-success" />
          <p className="text-success text-sm">{updateSuccess}</p>
          <Button variant="ghost" size="sm" onClick={() => setUpdateSuccess(null)} className="mr-auto text-success"><X className="w-4 h-4" /></Button>
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <KpiCard title="المعاملات غير المحددة" value={summary.totalCount.toLocaleString('ar-EG-u-nu-latn')} subtitle={`${summary.percentageOfAllTransactions.toFixed(2)}% من الإجمالي`} icon={<AlertTriangle className="w-5 h-5" />} variant="warning" />
          <KpiCard title="إيرادات غير محددة" value={summary.totalRevenueCount.toLocaleString('ar-EG-u-nu-latn')} subtitle={`${summary.totalRevenueAmount.toLocaleString('ar-EG-u-nu-latn')} ج.م`} icon={<Wallet className="w-5 h-5" />} variant="danger" />
          <KpiCard title="مصروفات غير محددة" value={summary.totalExpenseCount.toLocaleString('ar-EG-u-nu-latn')} subtitle={`${summary.totalExpenseAmount.toLocaleString('ar-EG-u-nu-latn')} ج.م`} icon={<CreditCard className="w-5 h-5" />} variant="danger" />
          <KpiCard title="إجمالي المتأثر" value={`${summary.totalAmount.toLocaleString('ar-EG-u-nu-latn')} ج.م`} subtitle="يحتاج تصحيح" icon={<TrendingUp className="w-5 h-5" />} variant="primary" />
        </div>
      )}

      {selectedIds.size > 0 && (
        <div className="mb-6 p-4 rounded-xl bg-warning-soft border border-warning/20 flex flex-wrap items-center gap-4">
          <span className="text-sm text-warning font-medium">تم اختيار {selectedIds.size} معاملة</span>
          <div className="flex-1" />
          <Select value={bulkPaymentMethodId} onValueChange={setBulkPaymentMethodId}>
            <SelectTrigger className="w-48 bg-card border-border text-foreground"><SelectValue placeholder="اختر طريقة الدفع" /></SelectTrigger>
            <SelectContent className="bg-card border-border">
              {paymentMethods.map(pm => <SelectItem key={pm.ID} value={pm.ID.toString()} className="text-foreground">{pm.Name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button onClick={handleBulkUpdate} disabled={!bulkPaymentMethodId || updating} className="bg-warning hover:bg-warning/90 text-warning-foreground">
            {updating ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : <Save className="w-4 h-4 ml-2" />}تحديث
          </Button>
          <Button variant="ghost" size="sm" onClick={() => { setSelectedIds(new Set()); setSelectAll(false); }} className="text-muted-foreground">إلغاء</Button>
        </div>
      )}

      <div className="mb-6 p-4 rounded-xl bg-card/50 border border-border/50">
        <div className="flex items-center gap-2 mb-4 text-muted-foreground">
          <Filter className="w-4 h-4" /><span className="text-sm font-medium">الفلاتر</span>
          <Button variant="ghost" size="sm" onClick={resetFilters} className="mr-auto text-xs text-muted-foreground">إعادة ضبط</Button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input placeholder="بحث..." value={filters.search} onChange={(e) => setFilters(f => ({ ...f, search: e.target.value }))} className="pr-10 bg-card border-border text-foreground" />
          </div>
          <Select value={filters.type} onValueChange={(v) => setFilters(f => ({ ...f, type: v }))}>
            <SelectTrigger className="bg-card border-border text-foreground"><SelectValue placeholder="نوع المعاملة" /></SelectTrigger>
            <SelectContent className="bg-card border-border">
              <SelectItem value="all" className="text-foreground">الكل</SelectItem>
              <SelectItem value="revenue" className="text-foreground">إيرادات</SelectItem>
              <SelectItem value="expense" className="text-foreground">مصروفات</SelectItem>
            </SelectContent>
          </Select>
          <Select value={filters.categoryId} onValueChange={(v) => setFilters(f => ({ ...f, categoryId: v }))}>
            <SelectTrigger className="bg-card border-border text-foreground"><SelectValue placeholder="الفئة" /></SelectTrigger>
            <SelectContent className="bg-card border-border max-h-60">
              <SelectItem value="all" className="text-foreground">جميع الفئات</SelectItem>
              {categories.map(cat => <SelectItem key={cat.ExpINID} value={cat.ExpINID.toString()} className="text-foreground">{cat.CatName}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input type="date" placeholder="من تاريخ" value={filters.fromDate} onChange={(e) => setFilters(f => ({ ...f, fromDate: e.target.value }))} className="bg-card border-border text-foreground" />
          <Input type="date" placeholder="إلى تاريخ" value={filters.toDate} onChange={(e) => setFilters(f => ({ ...f, toDate: e.target.value }))} className="bg-card border-border text-foreground" />
        </div>
      </div>

      <div className="rounded-xl border border-border/50 overflow-hidden bg-card/30">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="border-border hover:bg-transparent">
                <TableHead className="w-12 py-4"><Checkbox checked={selectAll} onCheckedChange={toggleSelectAll} className="border-border" /></TableHead>
                <TableHead className="text-muted-foreground font-medium">التاريخ</TableHead>
                <TableHead className="text-muted-foreground font-medium">النوع</TableHead>
                <TableHead className="text-muted-foreground font-medium">المبلغ</TableHead>
                <TableHead className="text-muted-foreground font-medium">الفئة</TableHead>
                <TableHead className="text-muted-foreground font-medium">الوصف</TableHead>
                <TableHead className="text-muted-foreground font-medium">المنشئ</TableHead>
                <TableHead className="text-muted-foreground font-medium">السبب المحتمل</TableHead>
                <TableHead className="text-muted-foreground font-medium">الثقة</TableHead>
                <TableHead className="text-muted-foreground font-medium">طريقة الدفع</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow><TableCell colSpan={10} className="py-16 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-muted-foreground" /><p className="mt-4 text-sm text-muted-foreground">جاري التحميل...</p></TableCell></TableRow>
              ) : transactions.length === 0 ? (
                <TableRow><TableCell colSpan={10} className="py-16 text-center"><div className="flex flex-col items-center gap-3"><CheckSquare className="w-12 h-12 text-success" /><p className="text-muted-foreground">لا توجد معاملات غير محددة</p></div></TableCell></TableRow>
              ) : (
                transactions.map((t) => (
                  <TableRow key={t.ID} className={cn('border-border hover:bg-muted/50', selectedIds.has(t.ID) && 'bg-warning-soft')}>
                    <TableCell className="py-4"><Checkbox checked={selectedIds.has(t.ID)} onCheckedChange={() => toggleSelect(t.ID)} className="border-border" /></TableCell>
                    <TableCell className="text-foreground"><div className="flex flex-col"><span>{t.invDate}</span><span className="text-xs text-muted-foreground">{t.invTime}</span></div></TableCell>
                    <TableCell><TypeBadge type={t.invType} /></TableCell>
                    <TableCell className="font-medium text-foreground">{t.GrandTolal.toLocaleString('ar-EG-u-nu-latn')} ج.م</TableCell>
                    <TableCell className="text-foreground">{t.CategoryName}</TableCell>
                    <TableCell className="text-muted-foreground max-w-xs truncate">{t.Notes || '-'}</TableCell>
                    <TableCell className="text-foreground">{t.UserName || 'غير معروف'}</TableCell>
                    <TableCell className="max-w-xs"><p className="text-xs text-muted-foreground leading-relaxed" title={t.possibleCause}>{t.possibleCause}</p></TableCell>
                    <TableCell><ConfidenceBadge confidence={t.causeConfidence} /></TableCell>
                    <TableCell>
                      <Select onValueChange={(v) => handleSingleUpdate(t.ID, parseInt(v))}>
                        <SelectTrigger className="w-32 h-8 text-xs bg-muted border-border text-foreground"><SelectValue placeholder="اختر" /></SelectTrigger>
                        <SelectContent className="bg-card border-border">
                          {paymentMethods.map(pm => <SelectItem key={pm.ID} value={pm.ID.toString()} className="text-foreground text-xs">{pm.Name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        {!loading && transactions.length > 0 && (
          <div className="flex items-center justify-between p-4 border-t border-border">
            <span className="text-sm text-muted-foreground">عرض {((page - 1) * limit) + 1} - {Math.min(page * limit, totalCount)} من {totalCount}</span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="border-border text-foreground"><ChevronRight className="w-4 h-4" /></Button>
              <span className="text-sm text-muted-foreground px-3">صفحة {page} من {totalPages}</span>
              <Button variant="outline" size="sm" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="border-border text-foreground"><ChevronLeft className="w-4 h-4" /></Button>
            </div>
          </div>
        )}
      </div>

      {/* Diagnostic Report Modal */}
      <Dialog open={showDiagnostic} onOpenChange={setShowDiagnostic}>
        <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto bg-card border-border" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-foreground flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-warning" />
              تقرير التحليل التشخيصي
            </DialogTitle>
          </DialogHeader>

          {loadingDiagnostic ? (
            <div className="py-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-muted-foreground" /><p className="mt-4 text-muted-foreground">جاري تحميل التقرير...</p></div>
          ) : diagnosticData ? (
            <div className="space-y-6">
              {/* Summary */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="p-4 rounded-lg bg-muted/50"><p className="text-xs text-muted-foreground">المعاملات المفحوصة</p><p className="text-xl font-bold text-foreground">{diagnosticData.summary.totalTransactionsScanned.toLocaleString('ar-EG-u-nu-latn')}</p></div>
                <div className="p-4 rounded-lg bg-destructive-soft border border-destructive/20"><p className="text-xs text-destructive">غير محددة</p><p className="text-xl font-bold text-destructive">{diagnosticData.summary.unspecifiedCount.toLocaleString('ar-EG-u-nu-latn')}</p></div>
                <div className="p-4 rounded-lg bg-muted/50"><p className="text-xs text-muted-foreground">النسبة</p><p className="text-xl font-bold text-foreground">{diagnosticData.summary.unspecifiedPercentage.toFixed(2)}%</p></div>
                <div className="p-4 rounded-lg bg-muted/50"><p className="text-xs text-muted-foreground">أقدم تاريخ</p><p className="text-sm font-bold text-foreground">{diagnosticData.summary.earliestUnspecifiedDate || 'N/A'}</p></div>
              </div>

              {/* Root Cause */}
              <div className="p-4 rounded-lg bg-warning-soft border border-warning/20">
                <h3 className="text-warning font-medium mb-2">السبب الجذري الرئيسي</h3>
                <p className="text-foreground">{diagnosticData.rootCauseAnalysis.primaryCause}</p>
                <div className="mt-3 flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">الثقة:</span>
                  <ConfidenceBadge confidence={diagnosticData.rootCauseAnalysis.confidence} />
                </div>
              </div>

              {/* Contributing Factors */}
              {diagnosticData.rootCauseAnalysis.contributingFactors.length > 0 && (
                <div>
                  <h3 className="text-muted-foreground text-sm font-medium mb-2">العوامل المساهمة</h3>
                  <ul className="space-y-1">
                    {diagnosticData.rootCauseAnalysis.contributingFactors.map((factor: string, i: number) => (
                      <li key={i} className="text-sm text-foreground flex items-center gap-2"><span className="w-1.5 h-1.5 rounded-full bg-warning" />{factor}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Recommendations */}
              <div className="space-y-3">
                <h3 className="text-muted-foreground text-sm font-medium">التوصيات</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="p-3 rounded-lg bg-destructive-soft border border-destructive/20">
                    <p className="text-xs text-destructive font-medium mb-2">فورية</p>
                    <ul className="space-y-1">
                      {diagnosticData.recommendations.immediate.map((r: string, i: number) => <li key={i} className="text-xs text-foreground">• {r}</li>)}
                    </ul>
                  </div>
                  <div className="p-3 rounded-lg bg-warning-soft border border-warning/20">
                    <p className="text-xs text-warning font-medium mb-2">قصيرة المدى</p>
                    <ul className="space-y-1">
                      {diagnosticData.recommendations.shortTerm.map((r: string, i: number) => <li key={i} className="text-xs text-foreground">• {r}</li>)}
                    </ul>
                  </div>
                  <div className="p-3 rounded-lg bg-success-soft border border-success/20">
                    <p className="text-xs text-success font-medium mb-2">طويلة المدى</p>
                    <ul className="space-y-1">
                      {diagnosticData.recommendations.longTerm.map((r: string, i: number) => <li key={i} className="text-xs text-foreground">• {r}</li>)}
                    </ul>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
