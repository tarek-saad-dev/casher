'use client';

import { useEffect, useState } from 'react';
import { History, AlertCircle, Wand2, RefreshCw } from 'lucide-react';
import CustomerRecentSales from './CustomerRecentSales';
import CustomerVisitSummary from './CustomerVisitSummary';
import CustomerRecommendation from './CustomerRecommendation';
import CustomerHistorySkeleton from './CustomerHistorySkeleton';

interface SaleDetail {
  serviceName: string;
  barberName: string | null;
}

interface RecentSale {
  invID: number;
  invDate: string;
  invTime: string;
  grandTotal: number;
  daysAgo: number;
  services: SaleDetail[];
  paymentMethod?: string | null;
  userName?: string | null;
}

interface VisitSummary {
  totalVisits: number;
  avgVisitGapDays: number | null;
  daysSinceLastVisit: number | null;
  avgSpend: number;
  mostRepeatedService: string | null;
  mostRepeatedServiceCount: number;
  visitPattern: 'regular' | 'overdue' | 'returning' | 'new' | 'insufficient_data';
}

interface Recommendation {
  type: 'maintenance' | 'winback' | 'premium' | 'repeat_service' | 'welcome';
  message: string;
  priority: 'high' | 'medium' | 'low';
}

interface AutoFillService {
  proID: number;
  proName: string;
  empID: number;
  empName: string;
  sPrice: number;
  bonus: number;
}

export interface LastSaleAutoFill {
  paymentMethodId: number | null;
  paymentMethodName: string | null;
  barberEmpID: number | null;
  barberName: string | null;
  services: AutoFillService[];
}

interface CustomerHistoryData {
  customerID: number;
  customerName: string;
  customerPhone: string;
  recentSales: RecentSale[];
  lastSaleForAutoFill: LastSaleAutoFill | null;
  summary: VisitSummary;
  recommendation: Recommendation;
}

interface CustomerHistoryPanelProps {
  customerID: number | null;
  onAutoFill?: (data: LastSaleAutoFill) => void;
}

export default function CustomerHistoryPanel({ customerID, onAutoFill }: CustomerHistoryPanelProps) {
  const [requestVersion, setRequestVersion] = useState(0);
  const [result, setResult] = useState<{
    customerID: number;
    version: number;
    data: CustomerHistoryData | null;
    error: string | null;
  } | null>(null);

  // Only display a result belonging to the current selection and request.
  // This also guards the render before the effect cleanup has run.
  const currentResult = result?.customerID === customerID && result.version === requestVersion
    ? result
    : null;
  const data = currentResult?.data ?? null;
  const error = currentResult?.error ?? null;
  const loading = !!customerID && !currentResult;

  useEffect(() => {
    if (!customerID) {
      setResult(null);
      return;
    }

    const controller = new AbortController();
    const loadHistory = async () => {
      try {
        const res = await fetch(`/api/customers/${customerID}/history-summary`, {
          signal: controller.signal,
        });

        if (!res.ok) {
          const errorData = await res.json();
          throw new Error(errorData.error || 'فشل تحميل بيانات العميل');
        }

        const historyData: CustomerHistoryData = await res.json();
        if (controller.signal.aborted) return;
        if (historyData.customerID !== customerID) {
          throw new Error('تعذر التحقق من سجل العميل، حاول مرة أخرى');
        }
        setResult({ customerID, version: requestVersion, data: historyData, error: null });
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setResult({
          customerID,
          version: requestVersion,
          data: null,
          error: err instanceof Error ? err.message : 'خطأ في تحميل بيانات العميل',
        });
      }
    };

    loadHistory();
    return () => controller.abort();
  }, [customerID, requestVersion]);

  // Don't render anything if no customer selected
  if (!customerID) {
    return null;
  }

  return (
    <div className="space-y-3" dir="rtl">
      {/* Header */}
      <div className="flex items-center gap-2 pb-2 border-b border-border">
        <History className="w-4 h-4 text-primary" />
        <h3 className="text-sm font-bold">آخر زيارات العميل</h3>
      </div>

      {/* Loading State */}
      {loading && <div role="status" aria-busy="true"><p className="sr-only">جاري تحميل سجل العميل</p><CustomerHistorySkeleton /></div>}

      {/* Error State */}
      {error && !loading && (
        <div role="alert" className="space-y-2 rounded-lg border border-destructive/30 bg-destructive-soft p-3 text-destructive">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="break-words text-xs">{error}</span>
          </div>
          <button type="button" onClick={() => setRequestVersion((version) => version + 1)} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><RefreshCw className="size-4" aria-hidden="true" /> إعادة المحاولة</button>
        </div>
      )}

      {/* Data Display */}
      {data && !loading && !error && (
        <>
          {/* Auto-fill button */}
          {data.lastSaleForAutoFill && onAutoFill && (
            <button
              type="button"
              onClick={() => onAutoFill(data.lastSaleForAutoFill!)}
              className="flex min-h-11 w-full flex-wrap items-center justify-center gap-2 rounded-lg border border-primary/30 bg-primary-soft px-3 py-2.5 text-sm font-semibold text-primary hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Wand2 className="w-3.5 h-3.5" />
              تطبيق آخر زيارة تلقائياً
              {data.lastSaleForAutoFill.barberName && (
                <span className="text-[10px] text-muted-foreground font-normal">({data.lastSaleForAutoFill.barberName})</span>
              )}
            </button>
          )}

          {/* Recent Sales */}
          <div>
            <h4 className="text-xs font-bold text-muted-foreground mb-2">آخر 3 مبيعات</h4>
            <CustomerRecentSales sales={data.recentSales} />
          </div>

          {/* Visit Summary */}
          <CustomerVisitSummary summary={data.summary} />

          {/* Recommendation */}
          <CustomerRecommendation recommendation={data.recommendation} />
        </>
      )}
    </div>
  );
}
