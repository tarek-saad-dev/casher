'use client';

import { useState, useEffect } from 'react';
import {
  Crown, ShoppingBag, Package, Tag, AlertTriangle, Users,
  RefreshCw, ArrowUpRight, Store, Gift, Settings, BarChart3
} from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import StatCard from '@/components/cut-club/StatCard';
import PremiumCard from '@/components/cut-club/PremiumCard';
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
  { label: 'صناديق الغموض', href: '/admin/cut-club/mystery-boxes', icon: Gift, color: 'text-brand' },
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
    <div className="min-h-screen bg-background text-foreground">
      <PageHeader
        icon={Crown}
        title="CUT CLUB"
        description="لوحة التحكم الرئيسية لإدارة اقتصاد الولاء"
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={fetchStats}
            className="border-border hover:bg-surface-muted"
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
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <StatCard
                title="إجمالي المنتجات"
                value={formatNumber(stats?.totalItems || 0)}
                icon={Package}
                iconColor="text-info"
                iconBgColor="bg-info-soft"
              />
              <StatCard
                title="المنتجات النشطة"
                value={formatNumber(stats?.activeItems || 0)}
                icon={Tag}
                iconColor="text-success"
                iconBgColor="bg-success-soft"
              />
              <StatCard
                title="المنتجات المميزة"
                value={formatNumber(stats?.featuredItems || 0)}
                icon={Crown}
                iconColor="text-warning"
                iconBgColor="bg-warning-soft"
              />
              <StatCard
                title="نفذ من المخزون"
                value={formatNumber(stats?.outOfStockItems || 0)}
                icon={AlertTriangle}
                iconColor="text-destructive"
                iconBgColor="bg-destructive-soft"
              />
              <StatCard
                title="إجمالي المشتريات"
                value={formatNumber(stats?.totalPurchases || 0)}
                icon={ShoppingBag}
                iconColor="text-info"
                iconBgColor="bg-info-soft"
              />
              <StatCard
                title="العناصر في المخزون"
                value={formatNumber(stats?.totalInventoryItems || 0)}
                icon={Users}
                iconColor="text-brand"
                iconBgColor="bg-brand-soft"
              />
            </div>

            <PremiumCard>
              <h2 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
                <BarChart3 className="h-5 w-5 text-warning" />
                الوصول السريع
              </h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {quickLinks.map((link) => (
                  <Link key={link.href} href={link.href} className="group">
                    <div className="p-4 rounded-lg bg-surface-muted border border-border hover:border-warning/50 hover:bg-surface-muted transition-all">
                      <link.icon className={`h-6 w-6 mb-2 ${link.color}`} />
                      <p className="font-medium text-foreground group-hover:text-warning transition-colors">{link.label}</p>
                      <ArrowUpRight className="h-4 w-4 text-muted-foreground group-hover:text-warning transition-colors mt-2" />
                    </div>
                  </Link>
                ))}
              </div>
            </PremiumCard>
          </>
        )}
      </div>
    </div>
  );
}
