'use client';

import type { ReactNode } from 'react';
import { Eye, Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Mobile (<md) cards for the loyalty clients list — the desktop 10-column
 * table in src/app/admin/loyalty/page.tsx cannot fit a phone. Same data and
 * same three actions (view / add points / subtract points) as the table;
 * formatters and the tier badge are passed in from the page so values render
 * identically in both layouts. Kept in its own file so the page only needs a
 * minimal insertion.
 */
export interface LoyaltyClientCardData {
  ClientID: number;
  ClientName: string;
  Phone: string;
  PointsBalance: number;
  LifetimeEarnedPoints: number;
  LifetimeAdjustedPoints: number;
  TierCode: string | null;
  TotalVisits: number;
  TotalSpend: number;
  LastVisitDate: string | null;
}

interface LoyaltyClientCardsProps<T extends LoyaltyClientCardData> {
  clients: T[];
  loading: boolean;
  formatPoints: (points: number) => string;
  formatCurrency: (amount: number) => string;
  formatDate: (dateString: string | null) => string;
  renderTierBadge: (tierCode: string | null) => ReactNode;
  onView: (client: T) => void;
  onAddPoints: (client: T) => void;
  onSubtractPoints: (client: T) => void;
}

export default function LoyaltyClientCards<T extends LoyaltyClientCardData>({
  clients,
  loading,
  formatPoints,
  formatCurrency,
  formatDate,
  renderTierBadge,
  onView,
  onAddPoints,
  onSubtractPoints,
}: LoyaltyClientCardsProps<T>) {
  return (
    <div className="space-y-3 p-3 md:hidden" aria-label="عملاء الولاء">
      {loading && clients.length === 0 ? (
        <div aria-busy="true" className="space-y-3">
          <span role="status" className="sr-only">
            جاري تحميل عملاء الولاء…
          </span>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-xl border border-border bg-card/60 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-4 w-2/5 bg-muted" />
                  <Skeleton className="h-3 w-3/5 bg-muted" />
                </div>
                <Skeleton className="h-6 w-16 shrink-0 rounded-full bg-muted" />
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <Skeleton className="h-10 w-full bg-muted" />
                <Skeleton className="h-10 w-full bg-muted" />
                <Skeleton className="h-10 w-full bg-muted" />
                <Skeleton className="h-10 w-full bg-muted" />
              </div>
              <Skeleton className="mt-3 h-11 w-full bg-muted" />
            </div>
          ))}
        </div>
      ) : clients.length === 0 ? (
        <div className="px-4 py-8 text-center text-muted-foreground">لا يوجد عملاء مطابقين للبحث</div>
      ) : (
        clients.map((client) => (
          <article
            key={client.ClientID}
            className="rounded-xl border border-border bg-card/60 p-3"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="break-words font-medium text-foreground">{client.ClientName}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  <bdi dir="ltr" className="tabular-nums">
                    #{client.ClientID}
                  </bdi>
                  {client.Phone ? (
                    <>
                      {' · '}
                      <bdi dir="ltr" className="tabular-nums">
                        {client.Phone}
                      </bdi>
                    </>
                  ) : null}
                </div>
                <div className="mt-2">{renderTierBadge(client.TierCode)}</div>
              </div>
              <div className="text-end">
                <div className="text-xs text-muted-foreground">رصيد النقاط</div>
                <div className="mt-0.5 text-lg font-bold text-warning">
                  <bdi className="tabular-nums">{formatPoints(client.PointsBalance)}</bdi>
                </div>
              </div>
            </div>

            <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">النقاط المكتسبة</dt>
                <dd className="mt-1 text-success">
                  <bdi className="tabular-nums">{formatPoints(client.LifetimeEarnedPoints)}</bdi>
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">التعديلات</dt>
                <dd className="mt-1 text-warning">
                  <bdi className="tabular-nums">{formatPoints(client.LifetimeAdjustedPoints)}</bdi>
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">الزيارات</dt>
                <dd className="mt-1 text-foreground">
                  <bdi className="tabular-nums">{client.TotalVisits}</bdi>
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">الإنفاق</dt>
                <dd className="mt-1 break-words text-foreground">
                  <bdi>{formatCurrency(client.TotalSpend)}</bdi>
                </dd>
              </div>
              <div className="col-span-2 min-w-0">
                <dt className="text-xs text-muted-foreground">آخر زيارة</dt>
                <dd className="mt-1 text-muted-foreground">
                  <bdi>{formatDate(client.LastVisitDate)}</bdi>
                </dd>
              </div>
            </dl>

            <div className="mt-3 flex gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => onView(client)}
                aria-label={`عرض تفاصيل ${client.ClientName}`}
                className="min-h-11 flex-1 touch-manipulation text-info hover:bg-info/20 hover:text-info"
              >
                <Eye className="ms-1.5 h-4 w-4" aria-hidden />
                عرض
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => onAddPoints(client)}
                aria-label={`إضافة نقاط إلى ${client.ClientName}`}
                className="min-h-11 flex-1 touch-manipulation text-success hover:bg-success/20 hover:text-success"
              >
                <Plus className="ms-1.5 h-4 w-4" aria-hidden />
                إضافة
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => onSubtractPoints(client)}
                disabled={client.PointsBalance <= 0}
                aria-label={`خصم نقاط من ${client.ClientName}`}
                className="min-h-11 flex-1 touch-manipulation text-destructive hover:bg-destructive/20 hover:text-destructive"
              >
                <Minus className="ms-1.5 h-4 w-4" aria-hidden />
                خصم
              </Button>
            </div>
          </article>
        ))
      )}
    </div>
  );
}
