'use client';

import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import type { TargetLikeRow } from '@/lib/payroll/employee-target/merge-daily-payroll-target-rows';

const fmt2 = (n: number | string) =>
  new Intl.NumberFormat('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n));

const fmt6 = (n: number | string) =>
  new Intl.NumberFormat('ar-EG-u-nu-latn', { maximumFractionDigits: 6 }).format(Number(n));

interface Props {
  open: boolean;
  onClose: () => void;
  workDate: string;
  target: TargetLikeRow | null;
}

export default function DailyTargetDetailsDialog({ open, onClose, workDate, target }: Props) {
  if (!target) return null;

  const persisted = target.persistenceStatus !== 'not_generated';
  const breakdown = persisted && target.calculationBreakdownJson
    ? (() => {
        try {
          const parsed = JSON.parse(target.calculationBreakdownJson) as {
            breakdown?: Array<{
              from: string;
              to: string | null;
              eligibleAmount: string;
              ratePercent: string;
              targetAmount: string;
            }>;
          };
          return parsed.breakdown ?? [];
        } catch {
          return [];
        }
      })()
    : target.previewBreakdown as Array<{
        from: string;
        to: string | null;
        eligibleAmount: string;
        ratePercent: string;
        targetAmount: string;
      }>;

  const amount = persisted ? target.storedTargetAmount : target.previewTargetAmount;
  const sales = persisted
    ? target.storedNetSalesAfterDiscount
    : target.currentNetSalesAfterDiscount;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="bg-card border-border text-foreground sm:max-w-lg max-h-[90vh] overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle>تفاصيل التارجت — {target.empName}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {!persisted && (
            <div className="p-2 rounded-lg border border-warning/30 bg-warning-soft text-warning text-xs">
              معاينة غير محفوظة بعد — اضغط «إعادة حساب التارجت فقط» لحفظ النتيجة.
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div><span className="text-muted-foreground">التاريخ</span><p>{workDate}</p></div>
            <div><span className="text-muted-foreground">خطة</span><p>#{target.targetPlanId}</p></div>
            <div><span className="text-muted-foreground">السريان</span><p>{target.planEffectiveFrom}{target.planEffectiveTo ? ` → ${target.planEffectiveTo}` : ' → مفتوح'}</p></div>
            <div><span className="text-muted-foreground">أساس الحساب</span><p>شهري تراكمي (من أول الشهر حتى اليوم)</p></div>
            <div><span className="text-muted-foreground">مبيعات اليوم</span><p className="text-info">{fmt2(sales ?? 0)}</p></div>
            <div>
              <span className="text-muted-foreground">مبيعات الشهر حتى الآن</span>
              <p className="text-info">
                {fmt2(
                  persisted
                    ? (target.storedMtdSales ?? target.currentMtdSales ?? 0)
                    : (target.currentMtdSales ?? 0),
                )}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">تارجت الشهر (حتى الآن)</span>
              <p className="text-success font-bold">
                {fmt2(
                  persisted
                    ? (target.storedMtdTargetAmount ?? target.previewMtdTargetAmount ?? 0)
                    : (target.previewMtdTargetAmount ?? 0),
                )}
              </p>
            </div>
            <div><span className="text-muted-foreground">فرق اليوم</span><p className="text-brand font-bold">{fmt2(amount ?? 0)}</p></div>
            <div><span className="text-muted-foreground">حالة التخزين</span><p>{target.persistenceStatus}</p></div>
            <div><span className="text-muted-foreground">آخر حساب</span><p>{target.updatedAt ?? target.generatedAt ?? '—'}</p></div>
          </div>

          {target.displayStatus === 'below_first_tier' && (
            <div className="p-2 rounded-lg border border-warning/30 bg-warning-soft text-warning text-xs">
              لسه متحسبلهوش تارجت — إجمالي الشهر تحت أول شريحة متفق عليها.
            </div>
          )}

          <div>
            <p className="text-xs text-muted-foreground mb-1">الشرائح الشهرية</p>
            <ul className="text-xs space-y-1 text-foreground">
              {(target.tiers as Array<{ sortOrder: number; dailyStartAmount: string; ratePercent: string }>).map((t) => (
                <li key={t.sortOrder}>
                  #{t.sortOrder}: من {fmt6(t.dailyStartAmount)} · {fmt6(t.ratePercent)}%
                </li>
              ))}
            </ul>
          </div>

          <div className="overflow-x-auto">
            <p className="text-xs text-muted-foreground mb-1">طريقة الحسبة على الإجمالي التراكمي</p>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-muted-foreground border-b border-border">
                  <th className="py-1 text-right">من</th>
                  <th className="py-1 text-right">إلى</th>
                  <th className="py-1 text-right">المبلغ المحتسب</th>
                  <th className="py-1 text-right">النسبة</th>
                  <th className="py-1 text-right">الناتج</th>
                </tr>
              </thead>
              <tbody>
                {breakdown.map((b, i) => (
                  <tr key={i} className="border-b border-border">
                    <td className="py-1">{fmt6(b.from)}</td>
                    <td className="py-1">{b.to == null ? '∞' : fmt6(b.to)}</td>
                    <td className="py-1">{fmt6(b.eligibleAmount)}</td>
                    <td className="py-1">{fmt6(b.ratePercent)}%</td>
                    <td className="py-1">{fmt6(b.targetAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm">
            تارجت الشهر حتى الآن:{' '}
            <span className="font-bold text-success">
              {fmt2(
                persisted
                  ? (target.storedMtdTargetAmount ?? target.previewMtdTargetAmount ?? amount ?? 0)
                  : (target.previewMtdTargetAmount ?? amount ?? 0),
              )}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">
            فرق اليوم (استحقاق الدفتر): {fmt2(amount ?? 0)}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
