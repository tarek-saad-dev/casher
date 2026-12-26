'use client';

import { useEffect, useRef, useState } from 'react';
import type { UntypedTreasuryInvoiceBreakdown } from '@/lib/treasury/incomeBreakdown';

const money = new Intl.NumberFormat('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function TreasuryUntypedInvoiceEvidence({ query, branchId, amount }: {
  query: string;
  branchId: number;
  amount: number;
}) {
  const [data, setData] = useState<UntypedTreasuryInvoiceBreakdown | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  async function show() {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setData(null);
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams(query);
      params.set('includeUntypedInvoiceEvidence', '1');
      params.set('expectedBranchId', String(branchId));
      const response = await fetch(`/api/treasury/daily-summary?${params}`, {
        cache: 'no-store',
        signal: request.signal,
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error ?? 'تعذر تحميل تفاصيل الفواتير.');
      }
      const result: UntypedTreasuryInvoiceBreakdown = await response.json();
      if (result.branchId !== branchId || Math.round(result.amount * 100) !== Math.round(amount * 100)) {
        throw new Error('الفرع أو المبلغ اتغير. حدّث تقرير الخزنة الأول.');
      }
      if (!request.signal.aborted) setData(result);
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'تعذر تحميل تفاصيل الفواتير.');
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }

  return (
    <div className="mt-3 border-t pt-3 text-sm">
      <button type="button" className="text-primary underline disabled:opacity-50" disabled={loading} onClick={() => void show()}>
        {loading ? 'جاري تحميل تفاصيل الفواتير…' : 'عرض فواتير البنود غير المصنفة'}
      </button>
      {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
      {data && (
        <>
          <p className="mt-2 text-muted-foreground">
            المبلغ هو نصيب البند من التحصيل الداخل للخزنة، مش قيمة الفاتورة بالكامل. الشرطة تعني إن النوع مش مسجل. وجود صنايعي على البند مش دليل إن البند خدمة.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[35rem] text-right">
              <thead><tr>
                <th className="p-2" scope="col">الفاتورة</th>
                <th className="p-2" scope="col">البند / الصنف</th>
                <th className="p-2" scope="col">نوع البند / الصنف / الفئة</th>
                <th className="p-2" scope="col">المبلغ (ج.م)</th>
              </tr></thead>
              <tbody>{data.lines.map(line => (
                <tr key={JSON.stringify([line.invoiceType, line.invoiceId, line.lineId])} className="border-t">
                  <td className="p-2">#{line.invoiceId} · {line.invoiceType}</td>
                  <td className="p-2">#{line.lineId} / {line.productId == null ? '—' : `#${line.productId}`}{line.productName ? ` · ${line.productName}` : ''}</td>
                  <td className="p-2"><bdi>{line.recordedLineType ?? '—'} / {line.catalogType ?? '—'} / {line.categoryType ?? '—'}</bdi></td>
                  <td className="p-2 tabular-nums"><bdi>{money.format(line.amount)}</bdi></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
