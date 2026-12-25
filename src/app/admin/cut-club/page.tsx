'use client';

import { useState, useEffect } from 'react';
import {
  Crown, ShoppingBag, Package, Tag, AlertTriangle, Users,
  RefreshCw, Store, Gift, Settings
} from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import StatCard from '@/components/cut-club/StatCard';
import { CardSkeleton } from '@/components/cut-club/LoadingSkeleton';
import { Button } from '@/components/ui/button';
import Link from 'next/link';

interface StoreStats {
  totalItems: number;
  activeItems: number;
  inactiveItems: number;
  featuredItems: number;
  outOfStockItems: number;
  totalCategories: number;
  activeCategories: number;
  totalPurchases: number;
  totalInventoryItems: number;
}

const quickLinks = [
  { label: 'إدارة المتجر', href: '/admin/cut-club/store', icon: Store, color: 'text-info' },
  { label: 'المخزون', href: '/admin/cut-club/inventory', icon: Package, color: 'text-success' },
  { label: 'صندوق المفاجأة', href: '/admin/cut-club/mystery-box', icon: Gift, color: 'text-brand' },
  { label: 'عروض الحجز والهدايا', href: '/admin/offers/booking', icon: Tag, color: 'text-warning' },
  { label: 'الإعدادات', href: '/admin/cut-club/settings', icon: Settings, color: 'text-muted-foreground' },
];

export default function CutClubOverviewPage() {
  const [stats, setStats] = useState<StoreStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchStats = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/admin/store/stats');
      const data = await res.json();
      if (data.ok) {
        setStats(data.stats);
      } else {
        setError(data.error || 'Failed to load stats');
      }
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStats();
  }, []);

  const formatNumber = (num: number) => new Intl.NumberFormat('ar-EG').format(num);

  return (
    <div className="min-h-full bg-background text-foreground">
      <PageHeader
        icon={Crown}
        title="CUT CLUB"
        description="لوحة التحكم الرئيسية لإدارة اقتصاد الولاء"
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={fetchStats}
            className="border-border hover:bg-muted"
          >
            <RefreshCw className="w-4 h-4 ml-2" />
            تحديث
          </Button>
        }
      />

      <div className="px-4 sm:px-6 py-6 space-y-6">
        {error && (
          <div className="p-4 rounded-lg bg-destructive-soft border border-destructive/30 text-destructive">
            {error}
          </div>
        )}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <StatCard
                title="المنتجات النشطة"
                value={formatNumber(stats?.activeItems || 0)}
                icon={Tag}
                iconColor="text-chart-5"
                iconBgColor="bg-chart-5/10"
              />
              <StatCard
                title="نفذ من المخزون"
                value={formatNumber(stats?.outOfStockItems || 0)}
                icon={AlertTriangle}
                iconColor="text-chart-6"
                iconBgColor="bg-chart-6/10"
              />
              <StatCard
                title="إجمالي المشتريات"
                value={formatNumber(stats?.totalPurchases || 0)}
                icon={ShoppingBag}
                iconColor="text-chart-1"
                iconBgColor="bg-chart-1/10"
              />
            </div>
            <details>
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-muted-foreground">إحصاءات إضافية (الإجمالي والمميزة وعناصر المخزون)</summary>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
              <StatCard
                title="إجمالي المنتجات"
                value={formatNumber(stats?.totalItems || 0)}
                icon={Package}
                iconColor="text-chart-4"
                iconBgColor="bg-chart-4/10"
              />
              <StatCard
                title="المنتجات المميزة"
                value={formatNumber(stats?.featuredItems || 0)}
                icon={Crown}
                iconColor="text-chart-3"
                iconBgColor="bg-chart-3/10"
              />
              <StatCard
                title="العناصر في المخزون"
                value={formatNumber(stats?.totalInventoryItems || 0)}
                icon={Users}
                iconColor="text-chart-2"
                iconBgColor="bg-chart-2/10"
              />
              </div>
            </details>

            <nav aria-label="الوصول السريع" className="flex flex-wrap gap-2">
              {quickLinks.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm font-medium text-foreground transition-colors hover:border-warning/50 hover:text-warning"
                >
                  <link.icon className={`h-4 w-4 ${link.color}`} />
                  {link.label}
                </Link>
              ))}
            </nav>
          </>
        )}
      </div>
    </div>
  );
}
