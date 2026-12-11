'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Activity, RefreshCw, Loader2, Clock, CalendarDays,
  Users, TrendingUp, History
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import DayControlCard from '@/components/operations/DayControlCard';
import SalonCloseReadinessCard from '@/components/operations/SalonCloseReadinessCard';
import ShiftControlCard from '@/components/operations/ShiftControlCard';
import TreasurySnapshotCard from '@/components/operations/TreasurySnapshotCard';
import AlertsCard from '@/components/operations/AlertsCard';
import type { OperationsStatus } from '@/lib/types/operations';
import { useSession } from '@/hooks/useSession';
import { formatShiftElapsed } from '@/lib/operations/viewOperationalState';
import { branchDisplayName } from '@/lib/operations/viewOperationalState';

const fmt = (n: number) =>
  new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 0 }).format(n);

export default function OperationsCenterPage() {
  const {
    refresh: refreshSession,
    stale,
    needsRollover,
    expectedBusinessDate,
    reconciliationError,
    viewBranch,
  } = useSession();
  const [status, setStatus] = useState<OperationsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    setError('');
    try {
      const res = await fetch('/api/operations/status');
      if (!res.ok) {
        const d = await res.json();
        setError(d.error || 'خطأ في جلب البيانات');
        return;
      }
      const data: OperationsStatus = await res.json();
      setStatus(data);
      setLastRefresh(new Date());
    } catch {
      setError('خطأ في الاتصال بالخادم');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Auto-refresh every 30s
  useEffect(() => {
    const id = setInterval(() => load(true), 30_000);
    return () => clearInterval(id);
  }, [load]);

  const isAdmin = status?.user?.UserLevel === 'admin';
  const hasActiveDay = !!status?.day;
  const hasActiveShift = !!status?.shift;

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <div className="w-14 h-14 rounded-2xl bg-muted flex items-center justify-center">
          <Activity className="w-7 h-7 text-warning animate-pulse" />
        </div>
        <p className="text-muted-foreground text-sm">جاري تحميل مركز التشغيل...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <p className="text-destructive text-sm">{error}</p>
        <Button onClick={() => load()} variant="outline" className="border-border">إعادة المحاولة</Button>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-8">

      {/* ── Page Header ────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-warning-soft border border-warning/20 flex items-center justify-center">
            <Activity className="w-6 h-6 text-warning" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-foreground">مركز التشغيل</h1>
            <p className="text-sm text-muted-foreground mt-0.5">إدارة اليوم والورديات والمتابعة اللحظية</p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {/* Status pills */}
          <div className="flex items-center gap-2">
            <span className={cn(
              'flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border',
              hasActiveDay
                ? 'bg-success-soft text-success border-success/30'
                : 'bg-muted text-muted-foreground border-border'
            )}>
              <span className={cn('w-1.5 h-1.5 rounded-full', hasActiveDay ? 'bg-success animate-pulse' : 'bg-muted')} />
              {hasActiveDay ? 'يوم نشط' : 'بدون يوم'}
            </span>
            <span className={cn(
              'flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border',
              hasActiveShift
                ? 'bg-info-soft text-info border-info/30'
                : 'bg-muted text-muted-foreground border-border'
            )}>
              <span className={cn('w-1.5 h-1.5 rounded-full', hasActiveShift ? 'bg-info animate-pulse' : 'bg-muted')} />
              {hasActiveShift ? 'وردية نشطة' : 'بدون وردية'}
            </span>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => load(true)}
            disabled={refreshing}
            className="border-border gap-2"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', refreshing && 'animate-spin')} />
            تحديث
          </Button>
        </div>
      </div>

      {/* ── Quick Stats Bar ─────────────────────────────────── */}
      {status && (hasActiveDay || hasActiveShift) && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <QuickStat
            icon={<TrendingUp className="w-4 h-4 text-success" />}
            label="مبيعات اليوم"
            value={fmt(status.daySummary?.totalRevenue || 0)}
            sub="ج.م"
          />
          <QuickStat
            icon={<Clock className="w-4 h-4 text-info" />}
            label="فواتير الوردية"
            value={`${status.shiftSummary?.salesCount || 0}`}
            sub="فاتورة"
          />
          <QuickStat
            icon={<Users className="w-4 h-4 text-warning" />}
            label="ورديات مفتوحة"
            value={`${status.allOpenShifts.length}`}
            sub="وردية"
            warn={status.allOpenShifts.length > 2}
          />
          <QuickStat
            icon={<CalendarDays className="w-4 h-4 text-muted-foreground" />}
            label="تاريخ اليوم"
            value={status.day ? new Date(status.day.NewDay).toLocaleDateString('ar-EG', { day: '2-digit', month: '2-digit' }) : '—'}
            sub={status.day ? new Date(status.day.NewDay).toLocaleDateString('ar-EG', { weekday: 'long' }) : 'لا يوجد'}
          />
        </div>
      )}

      {/* ── Automatic rollover status (admin) ───────────────── */}
      {isAdmin && (
        <div
          className={cn(
            'rounded-xl border p-4',
            stale
              ? 'border-warning/40 bg-warning-soft'
              : 'border-border bg-card',
          )}
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-foreground">التشغيل التلقائي لليوم</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {stale
                  ? '⚠ تعذر تجهيز يوم العمل الحالي'
                  : needsRollover
                    ? 'بانتظار التجهيز التلقائي'
                    : '● يعمل'}
              </p>
            </div>
            <div className="text-xs text-muted-foreground space-y-0.5 text-left sm:text-right" dir="ltr">
              <p>الوقت: 08:00 صباحًا</p>
              {expectedBusinessDate ? (
                <p>
                  المتوقع:{' '}
                  {new Date(expectedBusinessDate).toLocaleDateString('ar-EG', {
                    day: 'numeric',
                    month: 'long',
                  })}
                </p>
              ) : null}
              {viewBranch ? (
                <p className="text-muted-foreground">عرض: {branchDisplayName(viewBranch)}</p>
              ) : null}
            </div>
          </div>
          {stale && reconciliationError ? (
            <p className="mt-2 text-xs text-warning">أعد المحاولة من الشريط العلوي أو حدّث الصفحة.</p>
          ) : null}
        </div>
      )}

      {isAdmin && hasActiveDay ? <SalonCloseReadinessCard refreshKey={lastRefresh?.getTime() ?? 0} /> : null}

      {/* ── Main 4-Card Grid ────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <DayControlCard
          day={status?.day || null}
          daySummary={status?.daySummary || null}
          allOpenShifts={status?.allOpenShifts || []}
          canOpen={isAdmin}
          canClose={isAdmin}
          onRefresh={() => {
            void refreshSession();
            void load(true);
          }}
        />
        <ShiftControlCard
          day={status?.day || null}
          shift={status?.shift || null}
          shiftSummary={status?.shiftSummary || null}
          userDefaultShift={status?.userDefaultShift || null}
          canOpen={true}
          canClose={true}
          onRefresh={() => {
            void refreshSession();
            void load(true);
          }}
        />
        <TreasurySnapshotCard
          shiftSummary={status?.shiftSummary || null}
          hasActiveShift={hasActiveShift}
        />
        <AlertsCard alerts={status?.alerts || []} />
      </div>

      {/* ── Open Shifts Section (admin) ──────────────────────── */}
      {isAdmin && status?.allOpenShifts && status.allOpenShifts.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">الورديات المفتوحة</h2>
            <Badge className="bg-info-soft text-info border border-info/30 text-xs">
              {status.allOpenShifts.length}
            </Badge>
          </div>
          <div className="rounded-xl border border-border divide-y divide-border overflow-hidden">
            {status.allOpenShifts.map((s) => {
              const elapsed = formatShiftElapsed(s.StartDate, s.StartTime, now);
              return (
                <div
                  key={s.ID}
                  className="flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-surface-muted"
                >
                  <span className="font-medium text-foreground truncate min-w-0">{s.UserName}</span>
                  <span className="text-muted-foreground truncate">{s.ShiftName}</span>
                  <span className="text-muted-foreground whitespace-nowrap tabular-nums">
                    {elapsed || s.StartTime?.trim() || '—'}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* ── Recent Shift History ────────────────────────────── */}
      <RecentShiftHistory />

      {/* Last refresh indicator */}
      {lastRefresh && (
        <p className="text-xs text-muted-foreground text-center">
          آخر تحديث: {lastRefresh.toLocaleTimeString('ar-EG')}
        </p>
      )}
    </div>
  );
}

// ── Quick Stat Component ──────────────────────────────────────
function QuickStat({
  icon, label, value, sub, warn
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
  warn?: boolean;
}) {
  return (
    <div className={cn(
      'rounded-xl border p-4 flex items-center gap-3',
      warn ? 'bg-warning-soft border-warning/30' : 'bg-card border-border'
    )}>
      <div className={cn(
        'w-9 h-9 rounded-lg flex items-center justify-center',
        warn ? 'bg-warning-soft' : 'bg-muted'
      )}>
        {icon}
      </div>
      <div>
        <p className="text-xs text-muted-foreground">{label}</p>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span className="text-lg font-bold text-foreground tabular-nums">{value}</span>
          <span className="text-xs text-muted-foreground">{sub}</span>
        </div>
      </div>
    </div>
  );
}

// ── Recent Shift History Component ───────────────────────────
function RecentShiftHistory() {
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);

  interface HistoryRow {
    ID: number;
    NewDay: string;
    UserName: string;
    ShiftName: string;
    StartTime: string;
    EndTime: string | null;
    Status: boolean;
    salesCount: number;
    totalRevenue: number;
  }

  useEffect(() => {
    fetch('/api/shift/history')
      .then(r => r.json())
      .then(d => { if (Array.isArray(d)) setHistory(d); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const visible = expanded ? history : history.slice(0, 5);

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-foreground">سجل الورديات الأخيرة</h2>
          <History className="w-4 h-4 text-muted-foreground" />
        </div>
        {history.length > 5 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setExpanded(p => !p)}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            {expanded ? 'عرض أقل' : `عرض الكل (${history.length})`}
          </Button>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-6">
          <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
        </div>
      ) : history.length === 0 ? (
        <div className="text-center py-6 text-sm text-muted-foreground">لا يوجد سجل ورديات</div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[32rem] text-sm">
            <thead>
              <tr className="bg-card border-b border-border">
                <th className="px-4 py-3 text-right text-xs text-muted-foreground font-medium">المستخدم</th>
                <th className="px-4 py-3 text-right text-xs text-muted-foreground font-medium">الوردية</th>
                <th className="px-4 py-3 text-right text-xs text-muted-foreground font-medium">التاريخ</th>
                <th className="px-4 py-3 text-right text-xs text-muted-foreground font-medium hidden sm:table-cell">البداية</th>
                <th className="px-4 py-3 text-right text-xs text-muted-foreground font-medium hidden sm:table-cell">النهاية</th>
                <th className="px-4 py-3 text-left text-xs text-muted-foreground font-medium">المبيعات</th>
                <th className="px-4 py-3 text-center text-xs text-muted-foreground font-medium">الحالة</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(row => (
                <tr key={row.ID} className="border-t border-border hover:bg-surface-muted transition-colors">
                  <td className="px-4 py-3 font-medium text-foreground">{row.UserName}</td>
                  <td className="px-4 py-3 text-muted-foreground">{row.ShiftName}</td>
                  <td className="px-4 py-3 text-muted-foreground text-xs">
                    {new Date(row.NewDay).toLocaleDateString('ar-EG')}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground text-xs font-mono hidden sm:table-cell" dir="ltr">
                    {row.StartTime?.trim() || '—'}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground text-xs font-mono hidden sm:table-cell" dir="ltr">
                    {row.EndTime?.trim() || '—'}
                  </td>
                  <td className="px-4 py-3 text-left">
                    <span className="text-success font-mono text-xs">{fmt(row.totalRevenue)}</span>
                    <span className="text-muted-foreground text-xs mr-1">({row.salesCount})</span>
                  </td>
                  <td className="px-4 py-3 text-center">
                    {row.Status ? (
                      <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-info-soft text-info border border-info/20">
                        <span className="w-1.5 h-1.5 rounded-full bg-info animate-pulse" />
                        نشطة
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border">
                        مغلقة
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
