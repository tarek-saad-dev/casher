'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ShoppingCart,
  Edit2,
  Trash2,
  User,
  Phone,
  Calendar,
  CreditCard,
  Scissors,
  MoreVertical,
  RefreshCw,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import type { RecentInvoiceItem } from '@/lib/recentInvoices.types';
import { formatInvoiceDateTimeAr } from '@/lib/timeUtils';

interface SaleDetail {
  ProID: number;
  ProName: string;
  EmpID: number;
  EmpName: string;
  SPrice: number;
  Qty: number;
  Bonus: number;
}

interface RecentInvoiceCardProps {
  sale: RecentInvoiceItem;
  onEditSale?: (saleId: number) => void;
  onDeleteSale?: (saleId: number, invNo: number) => void;
  muted?: boolean;
}

function formatCurrency(amount: number) {
  return `${amount.toLocaleString('ar-EG')} جنيه`;
}

export default function RecentInvoiceCard({
  sale,
  onEditSale,
  onDeleteSale,
  muted = false,
}: RecentInvoiceCardProps) {
  const [expanded, setExpanded] = useState(false);
  const selection = useMemo(() => ({ id: sale.InvID }), [sale.InvID]);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    selection: typeof selection;
    attempt: number;
    items: SaleDetail[] | null;
  } | null>(null);
  const currentResult = result?.selection === selection && result.attempt === attempt ? result : null;
  const loadingDetails = expanded && !currentResult;
  const details = currentResult?.items ?? null;

  useEffect(() => {
    if (!expanded || currentResult) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(`/api/sales/${selection.id}`, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Invoice detail request failed');
        const data = await response.json();
        if (!data || data.invID !== selection.id || !Array.isArray(data.items)) {
          throw new Error('Invalid invoice details');
        }
        if (!controller.signal.aborted) setResult({ selection, attempt, items: data.items });
      } catch {
        if (!controller.signal.aborted) setResult({ selection, attempt, items: null });
      }
    };
    void load();
    return () => controller.abort();
  }, [expanded, currentResult, selection, attempt]);

  const handleExpand = () => setExpanded(value => !value);

  const titleClass = muted ? 'text-muted-foreground' : 'text-foreground';
  const subTextClass = muted ? 'text-muted-foreground/60' : 'text-muted-foreground';
  const bodyTextClass = muted ? 'text-muted-foreground' : 'text-foreground/80';
  const cardClass = muted
    ? 'bg-surface-muted/30 border-border/50'
    : 'bg-surface-muted/50 border-border';

  return (
    <div className={`overflow-hidden rounded-lg border ${cardClass}`}>
      <div className="p-3">
        <div className="mb-2 flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <ShoppingCart className={`h-4 w-4 ${muted ? 'text-muted-foreground/60' : 'text-primary'}`} />
              <span className={`text-sm font-bold ${titleClass}`}>فاتورة #{sale.InvNo}</span>
              <Badge variant={sale.RemainingAmount > 0 ? 'destructive' : 'default'} className="text-xs">
                {sale.RemainingAmount > 0 ? 'غير مكتملة' : 'مكتملة'}
              </Badge>
            </div>
            <div className={`flex items-center gap-1 text-xs ${subTextClass}`}>
              <Calendar className="h-3 w-3" />
              {formatInvoiceDateTimeAr(sale.InvDate, sale.InvTime)}
            </div>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" aria-label={`إجراءات الفاتورة ${sale.InvNo}`} className="size-11 shrink-0 p-0 focus-visible:ring-2 focus-visible:ring-ring">
                <MoreVertical className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-[100] border-border bg-surface-muted">
              <DropdownMenuItem
                onClick={() => onEditSale?.(sale.InvID)}
                className="text-foreground hover:bg-accent"
              >
                <Edit2 className="ml-2 h-4 w-4" />
                تعديل
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => onDeleteSale?.(sale.InvID, sale.InvNo)}
                className="text-destructive hover:bg-destructive/10"
              >
                <Trash2 className="ml-2 h-4 w-4" />
                حذف
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {sale.ClientName && (
          <div className={`mb-2 flex flex-wrap items-center gap-2 break-words text-xs ${bodyTextClass}`}>
            <User className={`h-3 w-3 ${subTextClass}`} />
            <span>{sale.ClientName}</span>
            {sale.Phone && (
              <>
                <Phone className={`h-3 w-3 ${subTextClass}`} />
                <span className={subTextClass}>{sale.Phone}</span>
              </>
            )}
          </div>
        )}

        {sale.ServicesSummary && (
          <div className={`mb-2 flex items-start gap-2 text-xs ${bodyTextClass}`}>
            <Scissors className={`mt-0.5 h-3 w-3 ${subTextClass}`} />
            <span className="line-clamp-2">{sale.ServicesSummary}</span>
            <Badge variant="outline" className={`text-xs ${muted ? 'border-border text-muted-foreground' : 'border-border text-foreground/80'}`}>
              {sale.ServiceCount} خدمات
            </Badge>
          </div>
        )}

        {sale.EmployeeNames && (
          <p className={`mb-2 text-[11px] ${subTextClass}`}>الصنايعي: {sale.EmployeeNames}</p>
        )}

        <div className="flex flex-wrap items-start justify-between gap-2 border-t border-border pt-2">
          <div className={`flex items-center gap-2 text-xs ${bodyTextClass}`}>
            <CreditCard className={`h-3 w-3 ${subTextClass}`} />
            <span className="break-words">{sale.PaymentMethodName}</span>
          </div>
          <div className="text-end">
            <div className={`text-base font-bold tabular-nums ${muted ? 'text-muted-foreground' : 'text-primary'}`}>
              {formatCurrency(sale.TotalPrice)}
            </div>
            {sale.Discount > 0 && (
              <div className={`text-xs ${muted ? 'text-muted-foreground/60' : 'text-primary'}`}>
                خصم: {formatCurrency(sale.Discount)}
              </div>
            )}
          </div>
        </div>

        <dl className="mt-2 grid grid-cols-2 gap-2 rounded-md border border-border bg-card p-2 text-xs">
          <div className="min-w-0"><dt className="text-muted-foreground">المدفوع</dt><dd className="mt-1 break-words font-semibold tabular-nums text-foreground">{formatCurrency(sale.PaidAmount)}</dd></div>
          <div className="min-w-0"><dt className="text-muted-foreground">المتبقي</dt><dd className={`mt-1 break-words font-semibold tabular-nums ${sale.RemainingAmount > 0 ? 'text-destructive' : 'text-foreground'}`}>{formatCurrency(sale.RemainingAmount)}</dd></div>
        </dl>

        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={handleExpand}
          aria-expanded={expanded}
          className={`mt-2 min-h-11 w-full text-sm ${subTextClass} hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring`}
        >
          {expanded ? 'إخفاء التفاصيل' : 'عرض التفاصيل'}
        </Button>
      </div>

      {expanded && (
        <div className={`border-t border-border p-3 ${muted ? 'bg-surface-muted/30' : 'bg-surface-muted/50'}`}>
          <h4 className={`mb-2 text-xs font-semibold ${bodyTextClass}`}>تفاصيل الخدمات:</h4>
          {loadingDetails ? (
            <p role="status" className={`flex items-center gap-2 text-xs ${subTextClass}`}><Loader2 className="size-4 animate-spin" aria-hidden="true" /> جاري تحميل تفاصيل الفاتورة...</p>
          ) : details === null ? (
            <div className="space-y-2" role="alert">
              <p className="text-sm text-destructive">تعذر تحميل تفاصيل الفاتورة.</p>
              <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => setAttempt(value => value + 1)}><RefreshCw className="size-4" aria-hidden="true" /> إعادة المحاولة</Button>
            </div>
          ) : details.length === 0 ? (
            <p className="text-xs text-muted-foreground">لا توجد تفاصيل خدمات لهذه الفاتورة.</p>
          ) : (
            <div className="space-y-2">
              {(details ?? []).map((detail, index) => (
                <div key={`${detail.ProID}-${index}`} className="flex flex-wrap items-start justify-between gap-2 text-xs">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <Scissors className={`h-3 w-3 ${subTextClass}`} />
                    <span className={bodyTextClass}>{detail.ProName}</span>
                    <span className={subTextClass}>({detail.EmpName})</span>
                  </div>
                  <div className="text-left">
                    <div className={bodyTextClass}>{formatCurrency(detail.SPrice)}</div>
                    {detail.Bonus > 0 && (
                      <div className="text-xs text-primary">عمولة: {formatCurrency(detail.Bonus)}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
