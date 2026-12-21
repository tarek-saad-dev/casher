'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Loader2, RefreshCw, Download, TrendingUp, TrendingDown,
  Wallet, Activity, CalendarDays, Users, ChevronUp, ChevronDown,
  ArrowRightLeft, List, Smartphone,
} from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import PastDateIncomeModal  from '@/components/treasury/PastDateIncomeModal';
import PastDateExpenseModal from '@/components/treasury/PastDateExpenseModal';
import PastDateTransferModal from '@/components/treasury/PastDateTransferModal';
import PaymentMethodDetailsModal from '@/components/treasury/PaymentMethodDetailsModal';
import type {
  TreasuryPeriodSummaryResponse,
  PeriodDayRow,
  PeriodPaymentMethod,
} from '@/lib/types/treasury';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  const v = isNaN(n) || !isFinite(n) ? 0 : n;
  return new Intl.NumberFormat('ar-EG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(v) + ' ج.م';
}

function fmtDate(iso: string): string {
  try {
    return new Date(iso + 'T00:00:00').toLocaleDateString('ar-EG', {
      year: 'numeric', month: 'short', day: 'numeric', weekday: 'short',
    });
  } catch {
    return iso;
  }
}

function todayISO(): string {
  return new Date().toISOString().split('T')[0];
}

function monthStartISO(): string {
  const d = new Date();
  d.setDate(1);
  return d.toISOString().split('T')[0];
}

function getCell(v: number): { text: string; cls: string } {
  const safe = isNaN(v) || !isFinite(v) ? 0 : v;
  return {
    text: fmt(safe),
    cls: safe > 0 ? 'text-success' : safe < 0 ? 'text-destructive' : 'text-muted-foreground',
  };
}

function statusBadge(status: PeriodDayRow['status']) {
  if (status === 'open')
    return <span className="px-1.5 py-0.5 text-[10px] rounded-md bg-success-soft text-success border border-success/20">مفتوح</span>;
  if (status === 'closed')
    return <span className="px-1.5 py-0.5 text-[10px] rounded-md bg-muted text-muted-foreground border border-border">مقفول</span>;
  return <span className="px-1.5 py-0.5 text-[10px] rounded-md bg-muted text-muted-foreground border border-border">—</span>;
}

// ─────────────────────────────────────────────────────────────────────────────
// KPI Card
// ─────────────────────────────────────────────────────────────────────────────

interface KpiCardProps {
  label: string;
  value: number | string;
  icon: React.ReactNode;
  colorClass: string;
  bgClass: string;
  borderClass: string;
  isCount?: boolean;
  onClick?: () => void;
}

function KpiCard({ label, value, icon, colorClass, bgClass, borderClass, isCount, onClick }: KpiCardProps) {
  return (
    <div className={`relative rounded-xl border p-4 ${bgClass} ${borderClass} ${onClick ? 'hover:border-success/60 focus-within:ring-2 focus-within:ring-success/50' : ''}`}>
      <div className="flex items-center gap-2 mb-2">
        <div className={`p-1.5 rounded-lg ${bgClass}`}>{icon}</div>
        <p className="text-xs text-muted-foreground">{label}</p>
      </div>
      <p className={`text-lg font-bold ${colorClass}`}>
        {isCount ? value : (typeof value === 'number' ? fmt(value) : value)}
      </p>
      {onClick && (
        <>
          <p className="mt-1 text-xs font-medium text-success">عرض تفاصيل الإيرادات ←</p>
          <button type="button" className="absolute inset-0 w-full rounded-xl cursor-pointer focus-visible:outline-none" onClick={onClick} aria-label="عرض تفاصيل الإيرادات" aria-haspopup="dialog" />
        </>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Page
// ─────────────────────────────────────────────────────────────────────────────

type SortKey = 'date' | 'totalIncome' | 'totalExpense' | 'netTotal' | 'transactionsCount' | string;

export default function TreasuryPeriodSummaryPage() {
  const searchParams = useSearchParams();
  const closingDate =
    searchParams.get('managerClosing') === '1' &&
    /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('date') || '')
      ? searchParams.get('date')!
      : null;
  const [data, setData]       = useState<TreasuryPeriodSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const [showIncomeBreakdown, setShowIncomeBreakdown] = useState(false);
  const [appliedFilters, setAppliedFilters] = useState<string | null>(null);
  const requestSequence = useRef(0);

  const [dateFrom, setDateFrom]   = useState(() => closingDate ?? monthStartISO());
  const [dateTo, setDateTo]       = useState(() => closingDate ?? todayISO());
  const [userId, setUserId]       = useState<string>('all');
  const incomeDetailsCurrent = appliedFilters === JSON.stringify([dateFrom, dateTo, userId]);
  useEffect(() => { if (!incomeDetailsCurrent) setShowIncomeBreakdown(false); }, [incomeDetailsCurrent]);

  const [sortKey, setSortKey]     = useState<SortKey>('date');
  const [sortAsc, setSortAsc]     = useState(true);

  const tableRef = useRef<HTMLDivElement>(null);

  // ── Action modals state ───────────────────────────────────────────────────
  const [activeModal, setActiveModal] = useState<'income' | 'expense' | 'transfer' | null>(null);
  const [modalDate, setModalDate]     = useState<string | undefined>(undefined);
  const [detailsModal, setDetailsModal] = useState<{
    paymentMethodKey: string;
    paymentMethodName: string;
    date: string;
  } | null>(null);

  const openModal = (mode: 'income' | 'expense' | 'transfer', date: string) => {
    setModalDate(date);
    setActiveModal(mode);
  };
  const closeModal = () => { setActiveModal(null); setModalDate(undefined); };
  const onActionSuccess = () => { closeModal(); load(dateFrom, dateTo, userId); };

  // ── Quick transfer-to-InstaPay ────────────────────────────────────────────
  // Multiple cells can transfer at once; keys are `${date}:${pmId}`.
  const instaBusyRef = useRef<Set<string>>(new Set());
  const transferIdempotencyRef = useRef<Map<string, string>>(new Map());
  const instaInFlightRef = useRef(0);
  const instaNeedsReloadRef = useRef(false);
  const [instaBusy, setInstaBusy] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    document.title = 'ملخص الخزنة الدوري | نظام نقاط البيع';
  }, []);

  const load = useCallback(async (from: string, to: string, uid: string) => {
    const sequence = ++requestSequence.current;
    setShowIncomeBreakdown(false);
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ dateFrom: from, dateTo: to });
      if (uid !== 'all') params.append('userId', uid);
      const res = await fetch(`/api/treasury/period-summary?${params}`);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'فشل التحميل');
      }
      const nextData: TreasuryPeriodSummaryResponse = await res.json();
      if (sequence !== requestSequence.current) return;
      setData(nextData);
      setAppliedFilters(JSON.stringify([from, to, uid]));
    } catch (e) {
      if (sequence === requestSequence.current) setError(e instanceof Error ? e.message : 'حدث خطأ غير متوقع');
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, []);

  // Auto-load on mount
  useEffect(() => { load(dateFrom, dateTo, userId); }, []); // eslint-disable-line

  const handleRefresh = () => load(dateFrom, dateTo, userId);

  // ── Sorting ───────────────────────────────────────────────────────────────

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc(p => !p);
    else { setSortKey(key); setSortAsc(true); }
  };

  const sortedDays = data
    ? [...data.days].sort((a, b) => {
        let av: number | string = 0;
        let bv: number | string = 0;
        if (sortKey === 'date') { av = a.date; bv = b.date; }
        else if (sortKey === 'totalIncome') { av = a.totalIncome; bv = b.totalIncome; }
        else if (sortKey === 'totalExpense') { av = a.totalExpense; bv = b.totalExpense; }
        else if (sortKey === 'netTotal') { av = a.netTotal; bv = b.netTotal; }
        else if (sortKey === 'transactionsCount') { av = a.transactionsCount; bv = b.transactionsCount; }
        else { av = a.paymentTotals[sortKey] ?? 0; bv = b.paymentTotals[sortKey] ?? 0; }
        if (av < bv) return sortAsc ? -1 : 1;
        if (av > bv) return sortAsc ? 1 : -1;
        return 0;
      })
    : [];

  // ── InstaPay quick-transfer ────────────────────────────────────────────────
  // Detect the InstaPay payment method (by name) so we can transfer into it.
  const instaPay = data?.paymentMethods.find(pm => {
    const n = (pm.name ?? '').toLowerCase();
    return n.includes('انستا') || n.includes('insta');
  }) ?? null;

  const transferToInstaPay = async (
    pm: PeriodPaymentMethod,
    day: PeriodDayRow,
    amount: number,
  ) => {
    if (!instaPay || amount <= 0) return;
    const key = `${day.date}:${pm.id}`;
    if (instaBusyRef.current.has(key)) return;

    instaBusyRef.current.add(key);
    instaInFlightRef.current += 1;
    setInstaBusy(new Set(instaBusyRef.current));
    setError(null);

    const idempotencyScope = `${day.date}:${pm.id}:${instaPay.id}:${amount}`;
    let idempotencyKey = transferIdempotencyRef.current.get(idempotencyScope);
    if (!idempotencyKey) {
      idempotencyKey = crypto.randomUUID();
      transferIdempotencyRef.current.set(idempotencyScope, idempotencyKey);
    }

    try {
      const res = await fetch('/api/treasury/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transferDate: day.date,
          amount,
          fromPaymentMethodId: pm.id,
          toPaymentMethodId: instaPay.id,
          notes: `تحويل تلقائي من ${pm.name} إلى ${instaPay.name}`,
          idempotencyKey,
        }),
      });
      const result = await res.json();
      if (!res.ok || !result.success) {
        throw new Error(result.error || 'فشل التحويل');
      }
      transferIdempotencyRef.current.delete(idempotencyScope);
      instaNeedsReloadRef.current = true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فشل التحويل إلى انستا باي');
    } finally {
      instaBusyRef.current.delete(key);
      instaInFlightRef.current -= 1;
      setInstaBusy(new Set(instaBusyRef.current));
      if (instaInFlightRef.current === 0 && instaNeedsReloadRef.current) {
        instaNeedsReloadRef.current = false;
        await load(dateFrom, dateTo, userId);
      }
    }
  };

  // ── CSV Export ────────────────────────────────────────────────────────────

  const exportCSV = () => {
    if (!data) return;
    const pms: PeriodPaymentMethod[] = data.paymentMethods;
    const headers = [
      'التاريخ', 'الحالة',
      'إجمالي الإيرادات', 'إجمالي المصروفات', 'صافي اليوم',
      ...pms.map(p => p.name),
      'عدد الحركات',
      'تراكمي الشهر - الإيرادات', 'تراكمي الشهر - المصروفات', 'تراكمي الشهر - الصافي',
      ...pms.map(p => `تراكمي - ${p.name}`),
    ];
    const rows = sortedDays.map(d => [
      d.date,
      d.status === 'open' ? 'مفتوح' : d.status === 'closed' ? 'مقفول' : '—',
      d.totalIncome,
      d.totalExpense,
      d.netTotal,
      ...pms.map(p => d.paymentTotals[String(p.id)] ?? 0),
      d.transactionsCount,
      d.monthToDateIncome   ?? 0,
      d.monthToDateExpense  ?? 0,
      d.monthToDateNetTotal ?? 0,
      ...pms.map(p => d.monthToDatePaymentTotals?.[String(p.id)] ?? 0),
    ]);

    const csvContent = [headers, ...rows]
      .map(r => r.map(c => `"${c}"`).join(','))
      .join('\n');

    const bom = '\uFEFF';
    const blob = new Blob([bom + csvContent], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `treasury-summary-${dateFrom}-to-${dateTo}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ── Th helper ─────────────────────────────────────────────────────────────

  const Th = ({
    label, sKey, sticky = false, colorClass = 'text-foreground',
  }: { label: string; sKey: SortKey; sticky?: boolean; colorClass?: string }) => (
    <th
      onClick={() => toggleSort(sKey)}
      className={`px-3 py-3 text-right text-xs font-semibold whitespace-nowrap cursor-pointer select-none
        hover:bg-muted transition-colors
        ${sticky ? (sKey === 'date' ? 'sticky bg-card z-10' : 'lg:sticky lg:left-0 bg-card z-10') : ''}
        ${colorClass}`}
      style={sticky && sKey === 'date' ? { right: 0 } : undefined}
    >
      <span className="flex items-center gap-1 justify-end">
        {label}
        {sortKey === sKey
          ? (sortAsc ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)
          : <span className="h-3 w-3 opacity-0"><ChevronUp className="h-3 w-3" /></span>}
      </span>
    </th>
  );

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="min-h-full bg-background p-3 sm:p-6" dir="rtl">
      <div className="max-w-[1600px] mx-auto space-y-5">

        {/* ── Header ──────────────────────────────────────────────────────── */}
        <PageHeader title="ملخص الخزنة الدوري" description="جدول تجميعي لحركات الخزنة يومياً خلال الفترة المحددة" icon={<CalendarDays />} eyebrow="الإدارة المالية">
          <div className="flex items-center gap-2">
            <button
              onClick={handleRefresh}
              disabled={loading}
              className="flex items-center gap-2 px-3 py-2 bg-muted text-foreground border border-border rounded-xl text-sm hover:bg-muted transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              تحديث
            </button>
            <button
              onClick={exportCSV}
              disabled={!data || loading}
              className="flex items-center gap-2 px-3 py-2 bg-success-soft text-success border border-success/20 rounded-xl text-sm hover:bg-success/15 transition-colors disabled:opacity-50"
            >
              <Download className="h-4 w-4" />
              تصدير CSV
            </button>
          </div>
        </PageHeader>

        {/* ── Filters ─────────────────────────────────────────────────────── */}
        <div className="bg-card border border-border rounded-2xl p-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
            {/* dateFrom */}
            <div>
              <label className="block text-xs text-muted-foreground mb-1.5">من تاريخ</label>
              <input
                type="date"
                value={dateFrom}
                onChange={e => setDateFrom(e.target.value)}
                className="w-full bg-muted border border-border text-foreground text-sm rounded-xl px-3 py-2 focus:outline-none focus:border-ring"
              />
            </div>
            {/* dateTo */}
            <div>
              <label className="block text-xs text-muted-foreground mb-1.5">إلى تاريخ</label>
              <input
                type="date"
                value={dateTo}
                onChange={e => setDateTo(e.target.value)}
                className="w-full bg-muted border border-border text-foreground text-sm rounded-xl px-3 py-2 focus:outline-none focus:border-ring"
              />
            </div>
            {/* User */}
            <div>
              <label className="block text-xs text-muted-foreground mb-1.5">المستخدم</label>
              <select
                value={userId}
                onChange={e => setUserId(e.target.value)}
                className="w-full bg-muted border border-border text-foreground text-sm rounded-xl px-3 py-2 focus:outline-none focus:border-ring"
              >
                <option value="all">كل المستخدمين</option>
                {data?.users.map(u => (
                  <option key={u.userId} value={String(u.userId)}>{u.userName}</option>
                ))}
              </select>
            </div>
            {/* Actions */}
            <div className="flex gap-2">
              <button
                onClick={handleRefresh}
                disabled={loading}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2 bg-success-soft text-success border border-success/25 rounded-xl text-sm font-medium hover:bg-success/15 transition-colors disabled:opacity-50"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                عرض
              </button>
            </div>
          </div>
        </div>

        {/* ── Error ───────────────────────────────────────────────────────── */}
        {error && (
          <div className="bg-destructive-soft border border-destructive/20 rounded-2xl p-4">
            <p className="text-destructive text-sm">{error}</p>
          </div>
        )}

        {/* ── Loading skeleton ─────────────────────────────────────────────── */}
        {loading && !data && (
          <div className="bg-card border border-border rounded-2xl p-12 flex flex-col items-center gap-4">
            <Loader2 className="h-10 w-10 animate-spin text-success" />
            <p className="text-muted-foreground text-sm">جاري تحميل بيانات الخزنة...</p>
          </div>
        )}

        {/* ── Content ─────────────────────────────────────────────────────── */}
        {data && (
          <>
            {/* KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <KpiCard
                label="إجمالي الإيرادات"
                onClick={!loading && !error && incomeDetailsCurrent && data.summary.incomeBreakdown ? () => setShowIncomeBreakdown(true) : undefined}
                value={data.summary.totalIncome}
                icon={<TrendingUp className="h-4 w-4 text-success" />}
                colorClass="text-success"
                bgClass="bg-success-soft"
                borderClass="border-success/15"
              />
              <KpiCard
                label="إجمالي المصروفات"
                value={data.summary.totalExpense}
                icon={<TrendingDown className="h-4 w-4 text-destructive" />}
                colorClass="text-destructive"
                bgClass="bg-destructive-soft"
                borderClass="border-destructive/15"
              />
              <KpiCard
                label="صافي الفترة"
                value={data.summary.netTotal}
                icon={<Wallet className={`h-4 w-4 ${data.summary.netTotal >= 0 ? 'text-success' : 'text-destructive'}`} />}
                colorClass={data.summary.netTotal >= 0 ? 'text-success' : 'text-destructive'}
                bgClass={data.summary.netTotal >= 0 ? 'bg-success-soft' : 'bg-destructive-soft'}
                borderClass={data.summary.netTotal >= 0 ? 'border-success/15' : 'border-destructive/15'}
              />
              {data.paymentMethods.slice(0, 2).map(pm => (
                <KpiCard
                  key={pm.id}
                  label={pm.name}
                  value={data.summary.totalByPaymentMethod[String(pm.id)] ?? 0}
                  icon={<Wallet className="h-4 w-4 text-warning" />}
                  colorClass="text-warning"
                  bgClass="bg-warning-soft"
                  borderClass="border-warning/15"
                />
              ))}
              <KpiCard
                label="عدد الحركات"
                value={data.summary.transactionsCount}
                icon={<Activity className="h-4 w-4 text-muted-foreground" />}
                colorClass="text-foreground"
                bgClass="bg-muted"
                borderClass="border-border"
                isCount
              />
            </div>

            {/* ── Table ──────────────────────────────────────────────────── */}
            <div className="bg-card border border-border rounded-2xl overflow-hidden">
              {/* table header */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                <div className="flex items-center gap-2">
                  <CalendarDays className="h-4 w-4 text-success" />
                  <span className="text-sm font-semibold text-foreground">
                    تفاصيل الأيام
                  </span>
                  <span className="px-2 py-0.5 text-[10px] bg-muted text-muted-foreground rounded-full border border-border">
                    {data.days.length} يوم
                  </span>
                </div>
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Users className="h-3.5 w-3.5" />
                  {data.summary.transactionsCount} حركة
                </div>
              </div>

              {data.days.length === 0 ? (
                <div className="p-12 flex flex-col items-center gap-3">
                  <CalendarDays className="h-10 w-10 text-muted-foreground" />
                  <p className="text-muted-foreground text-sm">لا توجد بيانات للفترة المحددة</p>
                </div>
              ) : (
                <div ref={tableRef} className="overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="bg-muted border-b border-border">
                        {/* Sticky: Date */}
                        <Th label="التاريخ"            sKey="date"              sticky colorClass="text-foreground" />
                        <Th label="الحالة"             sKey="status"            colorClass="text-foreground" />
                        <Th label="إجمالي الإيرادات"  sKey="totalIncome"       colorClass="text-success" />
                        <Th label="إجمالي المصروفات"  sKey="totalExpense"      colorClass="text-destructive" />
                        {/* Sticky: Net */}
                        <Th label="صافي اليوم"        sKey="netTotal"          sticky colorClass="text-info" />
                        {/* Dynamic PM columns */}
                        {data.paymentMethods.map(pm => (
                          <Th key={pm.id} label={pm.name} sKey={String(pm.id)} colorClass="text-warning" />
                        ))}
                        <Th label="عدد الحركات"       sKey="transactionsCount" colorClass="text-foreground" />
                        {/* Sticky actions column */}
                        <th className="px-3 py-3 text-right text-xs font-semibold text-muted-foreground whitespace-nowrap sticky left-0 bg-card z-10 border-r border-border">
                          إجراءات
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedDays.map((day, idx) => {
                        const net    = getCell(day.netTotal);
                        const mtdNet = getCell(day.monthToDateNetTotal ?? 0);
                        const isEven   = idx % 2 === 0;
                        // Each day pair (main row + MTD sub-row) shares the same stripe
                        const rowBg    = isEven ? 'bg-card' : 'bg-muted';
                        const mtdBg    = rowBg;
                        const stickyBg = isEven ? 'bg-card'    : 'bg-[#1f1f27]';
                        return (
                          <React.Fragment key={day.date}>
                            {/* ── Main day row ── */}
                            <tr
                              className={`border-b border-border hover:bg-muted transition-colors ${rowBg}`}
                            >
                              {/* Date — sticky right */}
                              <td
                                className={`px-3 py-2.5 text-right whitespace-nowrap sticky z-10 border-l border-border ${stickyBg}`}
                                style={{ right: 0 }}
                              >
                                <span className="text-sm font-semibold text-foreground">{fmtDate(day.date)}</span>
                              </td>
                              {/* Status */}
                              <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                {statusBadge(day.status)}
                              </td>
                              {/* Income */}
                              <td className="px-4 py-3.5 text-right whitespace-nowrap tabular-nums text-base text-success font-semibold">
                                {fmt(day.totalIncome)}
                              </td>
                              {/* Expense */}
                              <td className="px-4 py-3.5 text-right whitespace-nowrap tabular-nums text-base text-destructive font-semibold">
                                {fmt(day.totalExpense)}
                              </td>
                              {/* Net — sticky left */}
                              <td
                                className={`px-4 py-3.5 text-right whitespace-nowrap tabular-nums text-base font-bold lg:sticky lg:left-0 z-10 border-r border-border ${stickyBg} ${net.cls}`}
                              >
                                {net.text}
                              </td>
                              {/* Dynamic PM columns */}
                              {data.paymentMethods.map(pm => {
                                const v = day.paymentTotals[String(pm.id)] ?? 0;
                                const c = getCell(v);
                                return (
                                  <td key={pm.id} className="px-3 py-2.5 text-right whitespace-nowrap">
                                    <div className="flex items-center justify-end gap-1.5">
                                      <span className={`tabular-nums text-base ${c.cls}`}>
                                        {v === 0 ? <span className="text-muted-foreground">—</span> : c.text}
                                      </span>
                                      {/* Quick transfer this amount to InstaPay for this day */}
                                      {instaPay && pm.id !== instaPay.id && v > 0 && (
                                        <button
                                          type="button"
                                          onClick={() => transferToInstaPay(pm, day, v)}
                                          disabled={instaBusy.has(`${day.date}:${pm.id}`)}
                                          title={`تحويل ${c.text} من ${pm.name} إلى ${instaPay.name} — ${fmtDate(day.date)}`}
                                          className="shrink-0 p-1 rounded-md border border-brand/30 bg-brand-soft hover:bg-brand-soft text-brand hover:text-brand transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                          {instaBusy.has(`${day.date}:${pm.id}`)
                                            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                            : <Smartphone className="h-3.5 w-3.5" />}
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => setDetailsModal({
                                          paymentMethodKey: String(pm.id),
                                          paymentMethodName: pm.name,
                                          date: day.date,
                                        })}
                                        title={`تفاصيل ${pm.name} — ${fmtDate(day.date)}`}
                                        className="shrink-0 p-1 rounded-md border border-border bg-muted hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                                      >
                                        <List className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  </td>
                                );
                              })}
                              {/* TX count */}
                              <td className="px-4 py-3.5 text-right text-foreground tabular-nums text-base">
                                {day.transactionsCount}
                              </td>
                              {/* Actions — sticky left */}
                              <td
                                className={`px-2 py-2 text-right whitespace-nowrap sticky left-0 z-10 border-r border-border ${stickyBg}`}
                              >
                                <div className="flex items-center gap-1 justify-end">
                                  {/* Income */}
                                  <button
                                    onClick={() => openModal('income', day.date)}
                                    title={`إضافة إيراد ليوم ${day.date}`}
                                    className="inline-flex min-h-11 min-w-11 items-center justify-center md:min-h-0 md:min-w-0 p-1.5 rounded-lg bg-success-soft text-success border border-success/20 hover:bg-success/15 transition-colors"
                                  >
                                    <TrendingUp className="h-3.5 w-3.5" />
                                  </button>
                                  {/* Expense */}
                                  <button
                                    onClick={() => openModal('expense', day.date)}
                                    title={`إضافة مصروف ليوم ${day.date}`}
                                    className="inline-flex min-h-11 min-w-11 items-center justify-center md:min-h-0 md:min-w-0 p-1.5 rounded-lg bg-destructive-soft text-destructive border border-destructive/20 hover:bg-destructive-soft transition-colors"
                                  >
                                    <TrendingDown className="h-3.5 w-3.5" />
                                  </button>
                                  {/* Transfer */}
                                  <button
                                    onClick={() => openModal('transfer', day.date)}
                                    title={`تحويل ليوم ${day.date}`}
                                    className="inline-flex min-h-11 min-w-11 items-center justify-center md:min-h-0 md:min-w-0 p-1.5 rounded-lg bg-info-soft text-info border border-info/20 hover:bg-info-soft transition-colors"
                                  >
                                    <ArrowRightLeft className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>

                            {/* ── MTD sub-row ── */}
                            <tr
                              key={`${day.date}-mtd`}
                              className={`border-b-2 border-border hover:brightness-110 transition-colors ${mtdBg}`}
                            >
                              {/* Date label — sticky right */}
                              <td
                                className={`px-3 py-1.5 text-right whitespace-nowrap sticky z-10 border-l border-border ${mtdBg}`}
                                style={{ right: 0 }}
                              >
                                <span className="text-xs text-muted-foreground font-normal">
                                  ↩ تراكمي الشهر حتى {fmtDate(day.date)}
                                </span>
                              </td>
                              {/* Status — empty */}
                              <td className="px-3 py-1.5" />
                              {/* MTD Income */}
                              <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums text-sm text-success">
                                {fmt(day.monthToDateIncome ?? 0)}
                              </td>
                              {/* MTD Expense */}
                              <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums text-sm text-destructive">
                                {fmt(day.monthToDateExpense ?? 0)}
                              </td>
                              {/* MTD Net — sticky left */}
                              <td
                                className={`px-4 py-2 text-right whitespace-nowrap tabular-nums text-sm font-semibold lg:sticky lg:left-0 z-10 border-r border-border ${mtdBg} ${mtdNet.cls} opacity-75`}
                              >
                                {mtdNet.text}
                              </td>
                              {/* MTD per-PM */}
                              {data.paymentMethods.map(pm => {
                                const v = day.monthToDatePaymentTotals?.[String(pm.id)] ?? 0;
                                const c = getCell(v);
                                return (
                                  <td key={pm.id} className={`px-4 py-2 text-right whitespace-nowrap tabular-nums text-sm ${c.cls} opacity-60`}>
                                    {v === 0 ? <span className="text-muted-foreground">—</span> : c.text}
                                  </td>
                                );
                              })}
                              {/* TX count — empty for MTD */}
                              <td className="px-4 py-2" />
                              {/* Actions — empty for MTD sub-row */}
                              <td className={`px-2 py-1.5 sticky left-0 z-10 border-r border-border ${mtdBg}`} />
                            </tr>
                          </React.Fragment>
                        );
                      })}

                      {/* Totals row */}
                      <tr className="border-t-2 border-border bg-muted font-semibold">
                        <td className="px-3 py-3 text-right text-xs text-foreground sticky bg-muted z-10 border-l border-border" style={{ right: 0 }}>
                          الإجمالي
                        </td>
                        <td className="px-3 py-3 text-right text-muted-foreground text-xs">{data.days.length} يوم</td>
                        <td className="px-3 py-3 text-right tabular-nums text-success">{fmt(data.summary.totalIncome)}</td>
                        <td className="px-3 py-3 text-right tabular-nums text-destructive">{fmt(data.summary.totalExpense)}</td>
                        <td
                          className={`px-3 py-3 text-right tabular-nums lg:sticky lg:left-0 z-10 border-r border-border bg-muted
                            ${data.summary.netTotal >= 0 ? 'text-success' : 'text-destructive'}`}
                        >
                          {fmt(data.summary.netTotal)}
                        </td>
                        {data.paymentMethods.map(pm => {
                          const v = data.summary.totalByPaymentMethod[String(pm.id)] ?? 0;
                          const c = getCell(v);
                          return (
                            <td key={pm.id} className={`px-3 py-3 text-right tabular-nums ${c.cls}`}>
                              {v === 0 ? <span className="text-muted-foreground">—</span> : c.text}
                            </td>
                          );
                        })}
                        <td className="px-3 py-3 text-right text-foreground tabular-nums">{data.summary.transactionsCount}</td>
                        <td className="px-3 py-3 sticky left-0 z-10 bg-muted border-r border-border" />
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}

      </div>

      {data?.summary.incomeBreakdown && !loading && !error && incomeDetailsCurrent && (
        <Dialog open={showIncomeBreakdown} onOpenChange={setShowIncomeBreakdown}>
          <DialogContent dir="rtl" className="sm:max-w-2xl">
            <DialogHeader className="pe-8">
              <DialogTitle>تفاصيل إجمالي الإيرادات</DialogTitle>
              <DialogDescription>كل مصدر باسمه ومبلغه، حسب الفلاتر المطبقة على ملخص الخزنة.</DialogDescription>
            </DialogHeader>
            <div className="rounded-xl bg-success-soft p-4">
              <p className="text-xs text-muted-foreground">إجمالي الوارد</p>
              <p className="text-xl font-bold text-success tabular-nums">{fmt(data.summary.totalIncome)}</p>
            </div>
            <div className="divide-y divide-border">
              {data.summary.incomeBreakdown.length === 0 && (
                <p className="py-4 text-center text-sm text-muted-foreground">لا توجد حركات واردة في الفترة المحددة.</p>
              )}
              {data.summary.incomeBreakdown.map(source => (
                <details key={source.key} open className="py-3">
                  <summary className="cursor-pointer rounded-sm text-sm focus-visible:outline focus-visible:outline-2">
                    <span className="inline-flex w-[calc(100%-1.25rem)] flex-wrap items-baseline justify-between gap-2 align-top">
                      <span className="font-semibold">{source.label}</span>
                      <span className="font-bold tabular-nums">{fmt(source.amount)}</span>
                    </span>
                  </summary>
                  <dl className="ms-3 mt-2 space-y-1 border-s border-border ps-3">
                    {source.items.map(item => (
                      <div key={item.key} className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-xs">
                        <dt className="text-muted-foreground">{item.label}</dt>
                        <dd className="tabular-nums">{fmt(item.amount)}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              ))}
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-3 font-semibold">
              <span>مجموع التفاصيل</span>
              <span className="tabular-nums">{fmt(data.summary.incomeBreakdown.reduce((sum, source) => sum + source.amount, 0))}</span>
            </div>
            {Math.round(data.summary.incomeBreakdown.reduce((sum, source) => sum + source.amount, 0) * 100) !== Math.round(data.summary.totalIncome * 100) && (
              <p role="alert" className="text-sm text-destructive">يوجد فرق بين مجموع التفاصيل وإجمالي الخزنة، راجع البيانات.</p>
            )}
            <p className="text-xs text-muted-foreground leading-relaxed">توزع خصومات الفاتورة والتحصيل الجزئي على بنودها بنسبة قيمتها بعد خصم البند. الحركات الدفترية بلا قيد خزنة ليست جزءاً من إجمالي الوارد.</p>
          </DialogContent>
        </Dialog>
      )}

      {/* ── Action Modals ──────────────────────────────────────────────── */}
      {activeModal === 'income' && (
        <PastDateIncomeModal
          isOpen
          onClose={closeModal}
          onIncomeComplete={onActionSuccess}
          defaultDate={modalDate}
          entryDateReadOnly
          title="إضافة إيراد"
          subtitle="إضافة إيراد ليوم الصف"
        />
      )}
      {activeModal === 'expense' && (
        <PastDateExpenseModal
          isOpen
          onClose={closeModal}
          onExpenseComplete={onActionSuccess}
          defaultDate={modalDate}
        />
      )}
      {activeModal === 'transfer' && (
        <PastDateTransferModal
          isOpen
          onClose={closeModal}
          onTransferComplete={onActionSuccess}
          defaultDate={modalDate}
        />
      )}

      {detailsModal && (
        <PaymentMethodDetailsModal
          paymentMethodKey={detailsModal.paymentMethodKey}
          paymentMethodName={detailsModal.paymentMethodName}
          filters={{
            newDay: null,
            dateFrom: detailsModal.date,
            dateTo: detailsModal.date,
            shiftMoveId: null,
            userId: userId !== 'all' ? Number(userId) : null,
          }}
          onClose={() => setDetailsModal(null)}
        />
      )}
    </div>
  );
}
