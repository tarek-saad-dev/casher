'use client';

import { useState, useEffect } from 'react';
import {
  BarChart3, TrendingUp, TrendingDown, Coins, DollarSign,
  Users, ShoppingBag, Award
} from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import StatCard from '@/components/cut-club/StatCard';
import PremiumCard from '@/components/cut-club/PremiumCard';
import { CardSkeleton, ChartSkeleton } from '@/components/cut-club/LoadingSkeleton';

interface AnalyticsData {
  coinsGenerated: number;
  coinsSpent: number;
  outstandingLiability: number;
  avgClientBalance: number;
  avgPurchasesPerClient: number;
  vipConversionRate: number;
  monthlyData: {
    month: string;
    issued: number;
    spent: number;
    revenue: number;
  }[];
  tierDistribution: {
    tier: string;
    count: number;
    percentage: number;
  }[];
  topRewards: {
    name: string;
    purchases: number;
    usage: number;
  }[];
}

export default function AnalyticsPage() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchAnalytics = async () => {
    setLoading(true);
    try {
      const mockData: AnalyticsData = {
        coinsGenerated: 125840,
        coinsSpent: 45230,
        outstandingLiability: 80610,
        avgClientBalance: 235.7,
        avgPurchasesPerClient: 2.3,
        vipConversionRate: 8.2,
        monthlyData: [
          { month: 'يناير', issued: 18500, spent: 6200, revenue: 124000 },
          { month: 'فبراير', issued: 19200, spent: 6800, revenue: 136000 },
          { month: 'مارس', issued: 21000, spent: 7500, revenue: 148000 },
          { month: 'أبريل', issued: 22300, spent: 8100, revenue: 156000 },
          { month: 'مايو', issued: 23500, spent: 8900, revenue: 168000 },
          { month: 'يونيو', issued: 21340, spent: 7730, revenue: 152000 },
        ],
        tierDistribution: [
          { tier: 'BRONZE', count: 245, percentage: 71.6 },
          { tier: 'SILVER', count: 69, percentage: 20.2 },
          { tier: 'GOLD', count: 28, percentage: 8.2 },
          { tier: 'VIP', count: 12, percentage: 3.5 },
        ],
        topRewards: [
          { name: 'تسريحة مجانية', purchases: 145, usage: 98 },
          { name: 'خصم 20%', purchases: 89, usage: 76 },
          { name: 'ترقية VIP', purchases: 28, usage: 28 },
          { name: 'منتج العناية', purchases: 34, usage: 22 },
        ],
      };

      setData(mockData);
    } catch (error) {
      console.error('Failed to fetch analytics:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAnalytics();
  }, []);

  const formatNumber = (num: number) => {
    return new Intl.NumberFormat('ar-EG-u-nu-latn').format(num);
  };

  const formatCurrency = (num: number) => {
    return new Intl.NumberFormat('ar-EG-u-nu-latn', {
      style: 'currency',
      currency: 'EGP',
      minimumFractionDigits: 0,
    }).format(num);
  };

  return (
    <div className="min-h-full bg-background text-foreground">
      <PageHeader
        icon={BarChart3}
        title="تحليلات الاقتصاد"
        description="مراقبة صحة اقتصاد الولاء"
        gradient="from-primary-soft to-info-soft"
      />

      <div className="px-4 sm:px-6 py-6 space-y-6">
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
                title="النقاط الصادرة"
                value={formatNumber(data?.coinsGenerated || 0)}
                icon={Coins}
                trend={{ value: '+12.5%', isPositive: true }}
                iconColor="text-chart-3"
                iconBgColor="bg-chart-3/10"
              />
              <StatCard
                title="النقاط المستبدلة"
                value={formatNumber(data?.coinsSpent || 0)}
                icon={ShoppingBag}
                trend={{ value: '+8.3%', isPositive: true }}
                iconColor="text-chart-2"
                iconBgColor="bg-chart-2/10"
              />
              <StatCard
                title="الالتزامات المعلقة"
                value={formatNumber(data?.outstandingLiability || 0)}
                icon={TrendingUp}
                iconColor="text-chart-6"
                iconBgColor="bg-chart-6/10"
              />
              <StatCard
                title="متوسط رصيد العميل"
                value={formatNumber(Math.round(data?.avgClientBalance || 0))}
                icon={Users}
                iconColor="text-chart-4"
                iconBgColor="bg-chart-4/10"
              />
              <StatCard
                title="متوسط المشتريات/عميل"
                value={data?.avgPurchasesPerClient.toFixed(1) || '0'}
                icon={Award}
                iconColor="text-chart-5"
                iconBgColor="bg-chart-5/10"
              />
              <StatCard
                title="معدل التحويل لـ VIP"
                value={`${data?.vipConversionRate.toFixed(1)}%`}
                icon={TrendingUp}
                trend={{ value: '+2.1%', isPositive: true }}
                iconColor="text-chart-1"
                iconBgColor="bg-chart-1/10"
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <PremiumCard>
                <h2 className="text-lg font-bold text-foreground mb-6">النقاط الشهرية</h2>
                <div className="space-y-4">
                  {data?.monthlyData.map((month) => (
                    <div key={month.month} className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">{month.month}</span>
                        <div className="flex items-center gap-4">
                          <span className="text-success">
                            ↑ {formatNumber(month.issued)}
                          </span>
                          <span className="text-brand">
                            ↓ {formatNumber(month.spent)}
                          </span>
                        </div>
                      </div>
                      <div className="h-2 bg-muted rounded-full overflow-hidden">
                        <div className="h-full flex">
                          <div
                            className="bg-success"
                            style={{
                              width: `${(month.issued / (month.issued + month.spent)) * 100}%`,
                            }}
                          />
                          <div
                            className="bg-brand"
                            style={{
                              width: `${(month.spent / (month.issued + month.spent)) * 100}%`,
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </PremiumCard>

              <PremiumCard>
                <h2 className="text-lg font-bold text-foreground mb-6">الإيرادات المكافئة</h2>
                <div className="h-64 flex items-end justify-between gap-2">
                  {data?.monthlyData.map((month, index) => {
                    const maxRevenue = Math.max(...(data?.monthlyData.map(m => m.revenue) || [0]));
                    const height = (month.revenue / maxRevenue) * 100;
                    
                    return (
                      <div key={month.month} className="flex-1 flex flex-col items-center gap-2">
                        <div className="relative w-full group">
                          <div
                            className="w-full bg-gradient-to-t from-chart-1 to-chart-4 rounded-t-lg transition-all hover:from-chart-1/90 hover:to-chart-4/90"
                            style={{ height: `${height * 2}px` }}
                          />
                          <div className="absolute -top-8 left-1/2 -translate-x-1/2 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity bg-muted px-2 py-1 rounded text-xs whitespace-nowrap">
                            {formatCurrency(month.revenue)}
                          </div>
                        </div>
                        <span className="text-xs text-muted-foreground rotate-0">
                          {month.month.slice(0, 3)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </PremiumCard>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <PremiumCard>
                <h2 className="text-lg font-bold text-foreground mb-6">توزيع المستويات</h2>
                <div className="space-y-4">
                  {data?.tierDistribution.map((tier) => {
                    const colors = {
                      BRONZE: 'bg-warning',
                      SILVER: 'bg-muted-foreground',
                      GOLD: 'bg-warning',
                      VIP: 'bg-brand',
                    };
                    
                    return (
                      <div key={tier.tier} className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-medium text-foreground">{tier.tier}</span>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold text-foreground">
                              {formatNumber(tier.count)}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              ({tier.percentage.toFixed(1)}%)
                            </span>
                          </div>
                        </div>
                        <div className="h-3 bg-muted rounded-full overflow-hidden">
                          <div
                            className={`h-full ${colors[tier.tier as keyof typeof colors]} transition-all`}
                            style={{ width: `${tier.percentage}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </PremiumCard>

              <PremiumCard>
                <h2 className="text-lg font-bold text-foreground mb-6">أفضل المكافآت</h2>
                <div className="space-y-3">
                  {data?.topRewards.map((reward, index) => {
                    const usageRate = (reward.usage / reward.purchases) * 100;
                    
                    return (
                      <div
                        key={reward.name}
                        className="p-4 rounded-lg bg-muted/50 border border-border"
                      >
                        <div className="flex items-center justify-between mb-3">
                          <div className="flex items-center gap-3">
                            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-warning-soft border border-warning/30 text-warning font-bold text-sm">
                              {index + 1}
                            </div>
                            <span className="font-medium text-foreground">{reward.name}</span>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-3 sm:gap-4 text-sm">
                          <div>
                            <p className="text-muted-foreground text-xs">المشتريات</p>
                            <p className="font-bold text-foreground">{formatNumber(reward.purchases)}</p>
                          </div>
                          <div>
                            <p className="text-muted-foreground text-xs">الاستخدام</p>
                            <p className="font-bold text-success">{formatNumber(reward.usage)}</p>
                          </div>
                          <div>
                            <p className="text-muted-foreground text-xs">معدل الاستخدام</p>
                            <p className="font-bold text-brand">{usageRate.toFixed(0)}%</p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </PremiumCard>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
