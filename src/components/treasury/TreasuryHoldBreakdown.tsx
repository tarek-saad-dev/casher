'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2, Wallet, Users, PiggyBank, RefreshCw } from 'lucide-react';

interface HoldBreakdown {
  treasuryTotal: number;
  employeeEntitlements: number;
  employeeAdvancesReceivable: number;
  netProfit: number;
}

const fmt = (n: number) =>
  new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

export interface TreasuryHoldBreakdownFilters {
  newDay: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  shiftMoveId: number | null;
  userId: number | null;
}

export default function TreasuryHoldBreakdown({
  filters,
  reloadSignal = 0,
}: {
  filters: TreasuryHoldBreakdownFilters;
  reloadSignal?: number;
}) {
  const [attempt, setAttempt] = useState(0);

  const params = new URLSearchParams();
  if (filters.newDay !== null) params.append('newDay', filters.newDay);
  if (filters.dateFrom) params.append('dateFrom', filters.dateFrom);
  if (filters.dateTo) params.append('dateTo', filters.dateTo);
  if (filters.shiftMoveId !== null) params.append('shiftMoveId', String(filters.shiftMoveId));
  if (filters.userId !== null) params.append('userId', String(filters.userId));
  const queryStr = params.toString();

  const scope = useMemo(() => ({ queryStr, reloadSignal, attempt }), [queryStr, reloadSignal, attempt]);
  const [result, setResult] = useState<{ scope: typeof scope; data: HoldBreakdown | null; error: string } | null>(null);
  const currentResult = result?.scope === scope ? result : null;
  const data = currentResult?.data ?? null;
  const error = currentResult?.error ?? '';
  const loading = !currentResult;

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await fetch(`/api/treasury/hold-breakdown?${scope.queryStr}`, { signal: controller.signal, cache: 'no-store' });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'فشل تحميل توزيع رصيد الخزنة');
        if (!json || !['treasuryTotal', 'employeeEntitlements', 'employeeAdvancesReceivable', 'netProfit'].every(key => typeof json[key] === 'number' && Number.isFinite(json[key]))) {
          throw new Error('بيانات توزيع الخزنة غير مكتملة');
        }
        if (!controller.signal.aborted) setResult({ scope, data: json, error: '' });
      } catch (e) {
        if (!controller.signal.aborted) setResult({ scope, data: null, error: e instanceof Error ? e.message : 'حدث خطأ غير متوقع' });
      }
    };
    void load();
    return () => controller.abort();
  }, [scope]);

  return (
    <div className="rounded-xl sm:rounded-2xl border border-border bg-card p-3 sm:p-5">
      <div className="flex items-center justify-between gap-2 mb-3 sm:mb-4">
        <div>
          <h2 className="text-sm sm:text-base font-bold text-foreground">توزيع رصيد الخزنة</h2>
          <p className="text-[10px] sm:text-xs text-muted-foreground mt-0.5">
            صافي حركة الخزنة، واستحقاقات الموظفين، والمبلغ المتبقي بعد خصمها
          </p>
        </div>
        {loading && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground shrink-0" />}
      </div>

      {(filters.shiftMoveId !== null || filters.userId !== null) && (
        <p className="mb-3 rounded-lg border border-warning/25 bg-warning-soft p-3 text-xs text-foreground">
          صافي حركة الخزنة حسب الوردية أو المستخدم المحدد، بينما استحقاقات الموظفين تخص الفرع والفترة بالكامل؛ المتبقي ليس ربح الوردية أو المستخدم.
        </p>
      )}

      {loading ? (
        <p role="status" aria-busy="true" className="rounded-lg bg-muted p-4 text-sm text-muted-foreground">جاري تحميل توزيع الرصيد...</p>
      ) : error ? (
        <div role="alert" className="space-y-3 rounded-lg border border-destructive/20 bg-destructive-soft p-3">
          <p className="text-destructive text-sm">{error}</p>
          <button type="button" onClick={() => setAttempt(value => value + 1)} className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-4 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"><RefreshCw className="size-4" aria-hidden="true" /> إعادة المحاولة</button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl border border-border bg-muted p-3 sm:p-4">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="p-1.5 rounded-lg bg-info-soft">
                <Wallet className="w-4 h-4 text-info" />
              </span>
              <span className="text-xs sm:text-sm text-muted-foreground">صافي الخزنة (الفترة)</span>
            </div>
            <p className="text-lg sm:text-2xl font-bold text-info tabular-nums">
              {data ? fmt(data.treasuryTotal) : '—'}
              <span className="text-xs font-normal mr-1">ج.م</span>
            </p>
          </div>

          <div className="rounded-xl border border-warning/25 bg-warning-soft p-3 sm:p-4">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="p-1.5 rounded-lg bg-warning-soft">
                <Users className="w-4 h-4 text-warning" />
              </span>
              <span className="text-xs sm:text-sm text-muted-foreground">محتجز لاستحقاقات الموظفين</span>
            </div>
            <p className="text-lg sm:text-2xl font-bold text-warning tabular-nums">
              {data ? fmt(data.employeeEntitlements) : '—'}
              <span className="text-xs font-normal mr-1">ج.م</span>
            </p>
            {data && data.employeeAdvancesReceivable > 0 && (
              <p className="text-[10px] sm:text-xs text-muted-foreground mt-1">
                سلف مستحقة على الموظفين: {fmt(data.employeeAdvancesReceivable)} ج.م
              </p>
            )}
          </div>

          <div
            className={`rounded-xl border p-3 sm:p-4 ${
              data && data.netProfit < 0
                ? 'border-destructive/25 bg-destructive-soft'
                : 'border-success/25 bg-success-soft'
            }`}
          >
            <div className="flex items-center gap-2 mb-1.5">
              <span
                className={`p-1.5 rounded-lg ${
                  data && data.netProfit < 0 ? 'bg-destructive-soft' : 'bg-success-soft'
                }`}
              >
                <PiggyBank
                  className={`w-4 h-4 ${
                    data && data.netProfit < 0 ? 'text-destructive' : 'text-success'
                  }`}
                />
              </span>
              <span className="text-xs sm:text-sm text-muted-foreground">المتبقي بعد الاستحقاقات</span>
            </div>
            <p
              className={`text-lg sm:text-2xl font-bold tabular-nums ${
                data && data.netProfit < 0 ? 'text-destructive' : 'text-success'
              }`}
            >
              {data ? fmt(data.netProfit) : '—'}
              <span className="text-xs font-normal mr-1">ج.م</span>
            </p>
            <p className="text-[10px] sm:text-xs text-muted-foreground mt-1">
              = صافي حركة الخزنة − استحقاقات الموظفين. ليس صافي الربح المحاسبي.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
