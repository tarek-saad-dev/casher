'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, ShoppingBag } from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import OrdersTab from '@/components/commerce-admin/OrdersTab';
import ProductsTab from '@/components/commerce-admin/ProductsTab';
import StockTab from '@/components/commerce-admin/StockTab';
import PicksTab from '@/components/commerce-admin/PicksTab';
import ReportTab from '@/components/commerce-admin/ReportTab';
import type { AdminView } from '@/components/commerce-admin/types';

export default function CutStoreAdminPage() {
  const [view, setView] = useState<AdminView | null>(null);
  const [error, setError] = useState('');

  const [tick, setTick] = useState(0);
  const load = useCallback(async () => { setTick((t) => t + 1); }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch('/api/admin/commerce/products', { cache: 'no-store' });
        const data: AdminView = await res.json();
        if (!live) return;
        if (data.ok) { setView(data); setError(''); } else setError(data.error || 'مقدرناش نقرا المتجر');
      } catch { if (live) setError('مشكلة في الاتصال'); }
    })();
    return () => { live = false; };
  }, [tick]);

  const branchName = (id: number | null) => (id == null ? 'توصيل' : view?.branches.find((b) => b.id === id)?.name ?? `فرع ${id}`);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" dir="rtl">
      <PageHeader icon={ShoppingBag} title="CUT STORE" description="منتجات المتجر الأونلاين وطلباته والمخزون المحجوز" />
      <div className="space-y-4 p-3 sm:p-6">
        {view && !view.enabled && (
          <p className="rounded-lg border border-warning/50 bg-warning/15 p-3 text-sm font-medium text-foreground">
            المتجر مقفول للعملاء دلوقتي. تقدر تجهّز المنتجات هنا، ومحدش هيشوفها لحد ما المتجر يتفتح.
          </p>
        )}
        {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">{error}</p>}
        {!view ? (!error && <Loader2 className="mx-auto h-6 w-6 animate-spin text-foreground" />) : (
          <Tabs defaultValue="orders">
            <TabsList>
              <TabsTrigger value="orders">الطلبات</TabsTrigger>
              <TabsTrigger value="products">المنتجات</TabsTrigger>
              <TabsTrigger value="stock">المحجوز من المخزون</TabsTrigger>
              <TabsTrigger value="picks">ترشيحات الحلاقين</TabsTrigger>
              <TabsTrigger value="report">التقرير</TabsTrigger>
            </TabsList>
            <TabsContent value="orders" className="pt-4"><OrdersTab branchName={branchName} /></TabsContent>
            <TabsContent value="products" className="pt-4"><ProductsTab view={view} onChanged={load} /></TabsContent>
            <TabsContent value="stock" className="pt-4"><StockTab view={view} onChanged={load} /></TabsContent>
            <TabsContent value="picks" className="pt-4"><PicksTab view={view} /></TabsContent>
            <TabsContent value="report" className="pt-4"><ReportTab /></TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}
