'use client';

import { useState, useEffect } from 'react';
import {
  Crown, Award, Star, Zap, Gift, Calendar, Users, TrendingUp,
  Edit, Save, X
} from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import PremiumCard from '@/components/cut-club/PremiumCard';
import { CardSkeleton } from '@/components/cut-club/LoadingSkeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';

interface TierBenefit {
  id: string;
  nameAr: string;
  nameEn: string;
  icon: string;
}

interface LoyaltyTier {
  code: string;
  nameAr: string;
  nameEn: string;
  requiredLifetimeCoins: number;
  multiplier: number;
  color: string;
  gradient: string;
  benefits: TierBenefit[];
  memberCount: number;
}

const tierIcons = {
  BRONZE: Award,
  SILVER: Star,
  GOLD: Crown,
  VIP: Zap,
};

export default function TiersPage() {
  const [tiers, setTiers] = useState<LoyaltyTier[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingTier, setEditingTier] = useState<string | null>(null);

  const fetchTiers = async () => {
    setLoading(true);
    try {
      const mockTiers: LoyaltyTier[] = [
        {
          code: 'BRONZE',
          nameAr: 'برونزي',
          nameEn: 'Bronze',
          requiredLifetimeCoins: 0,
          multiplier: 1.0,
          color: 'text-warning',
          gradient: 'from-chart-3/25 to-warning-soft',
          benefits: [
            { id: '1', nameAr: 'كسب النقاط الأساسية', nameEn: 'Basic Points Earning', icon: 'coins' },
            { id: '2', nameAr: 'الوصول إلى المتجر', nameEn: 'Store Access', icon: 'store' },
          ],
          memberCount: 245,
        },
        {
          code: 'SILVER',
          nameAr: 'فضي',
          nameEn: 'Silver',
          requiredLifetimeCoins: 1000,
          multiplier: 1.25,
          color: 'text-muted-foreground',
          gradient: 'from-muted to-muted-foreground/20',
          benefits: [
            { id: '1', nameAr: 'مضاعف نقاط 1.25x', nameEn: '1.25x Points Multiplier', icon: 'trending' },
            { id: '2', nameAr: 'خصومات حصرية', nameEn: 'Exclusive Discounts', icon: 'tag' },
            { id: '3', nameAr: 'هدية عيد ميلاد', nameEn: 'Birthday Gift', icon: 'gift' },
          ],
          memberCount: 69,
        },
        {
          code: 'GOLD',
          nameAr: 'ذهبي',
          nameEn: 'Gold',
          requiredLifetimeCoins: 3000,
          multiplier: 1.5,
          color: 'text-warning',
          gradient: 'from-warning-soft to-chart-3/25',
          benefits: [
            { id: '1', nameAr: 'مضاعف نقاط 1.5x', nameEn: '1.5x Points Multiplier', icon: 'trending' },
            { id: '2', nameAr: 'أولوية الحجز', nameEn: 'Priority Booking', icon: 'calendar' },
            { id: '3', nameAr: 'تسريحة مجانية شهرياً', nameEn: 'Free Monthly Styling', icon: 'gift' },
            { id: '4', nameAr: 'دوران مزدوج', nameEn: 'Double Spin', icon: 'rotate' },
          ],
          memberCount: 28,
        },
        {
          code: 'VIP',
          nameAr: 'VIP',
          nameEn: 'VIP',
          requiredLifetimeCoins: 10000,
          multiplier: 2.0,
          color: 'text-brand',
          gradient: 'from-brand-soft to-primary-soft',
          benefits: [
            { id: '1', nameAr: 'مضاعف نقاط 2x', nameEn: '2x Points Multiplier', icon: 'trending' },
            { id: '2', nameAr: 'أولوية قصوى', nameEn: 'VIP Priority', icon: 'crown' },
            { id: '3', nameAr: 'خدمات مجانية', nameEn: 'Free Services', icon: 'gift' },
            { id: '4', nameAr: 'مكافآت حصرية', nameEn: 'Exclusive Rewards', icon: 'star' },
            { id: '5', nameAr: 'مدير حساب مخصص', nameEn: 'Dedicated Account Manager', icon: 'user' },
          ],
          memberCount: 12,
        },
      ];

      setTiers(mockTiers);
    } catch (error) {
      console.error('Failed to fetch tiers:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTiers();
  }, []);

  const formatNumber = (num: number) => {
    return new Intl.NumberFormat('ar-EG-u-nu-latn').format(num);
  };

  return (
    <div className="min-h-full bg-background text-foreground">
      <PageHeader
        icon={Crown}
        title="مستويات الولاء"
        description="إدارة مستويات العضوية والمزايا"
        gradient="from-warning-soft to-brand-soft"
      />

      <div className="px-4 sm:px-6 py-6 space-y-6">
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {Array.from({ length: 4 }).map((_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        ) : (
          <div className="space-y-6">
            {tiers.map((tier, index) => {
              const TierIcon = tierIcons[tier.code as keyof typeof tierIcons];
              const isEditing = editingTier === tier.code;

              return (
                <PremiumCard key={tier.code} className="relative overflow-hidden">
                  <div className={`absolute inset-0 bg-gradient-to-br ${tier.gradient} opacity-30`} />
                  
                  <div className="relative">
                    <div className="flex items-start justify-between mb-6">
                      <div className="flex items-center gap-4">
                        <div className={`flex h-16 w-16 items-center justify-center rounded-xl bg-gradient-to-br ${tier.gradient} border-2 border-border`}>
                          <TierIcon className={`h-8 w-8 ${tier.color}`} />
                        </div>
                        <div>
                          <div className="flex items-center gap-3 mb-2">
                            <h2 className={`text-2xl font-bold ${tier.color}`}>
                              {tier.nameAr}
                            </h2>
                            <Badge className="bg-muted text-foreground border-border">
                              {tier.nameEn}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-4 text-sm text-muted-foreground">
                            <div className="flex items-center gap-1">
                              <Users className="h-4 w-4" />
                              <span>{formatNumber(tier.memberCount)} عضو</span>
                            </div>
                            <div className="flex items-center gap-1">
                              <TrendingUp className="h-4 w-4" />
                              <span>{tier.multiplier}x مضاعف</span>
                            </div>
                          </div>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setEditingTier(isEditing ? null : tier.code)}
                        className={`${tier.color} hover:bg-muted`}
                      >
                        {isEditing ? (
                          <>
                            <X className="w-4 h-4 ml-2" />
                            إلغاء
                          </>
                        ) : (
                          <>
                            <Edit className="w-4 h-4 ml-2" />
                            تعديل
                          </>
                        )}
                      </Button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-4">
                        <div>
                          <Label className="text-muted-foreground text-sm mb-2 block">
                            النقاط المطلوبة (مدى الحياة)
                          </Label>
                          {isEditing ? (
                            <Input
                              type="number" inputMode="decimal"
                              defaultValue={tier.requiredLifetimeCoins}
                              className="bg-muted border-border"
                            />
                          ) : (
                            <p className="text-2xl font-bold text-foreground">
                              {formatNumber(tier.requiredLifetimeCoins)}
                            </p>
                          )}
                        </div>
                        <div>
                          <Label className="text-muted-foreground text-sm mb-2 block">
                            مضاعف النقاط
                          </Label>
                          {isEditing ? (
                            <Input
                              type="number" inputMode="decimal"
                              step="0.25"
                              defaultValue={tier.multiplier}
                              className="bg-muted border-border"
                            />
                          ) : (
                            <p className="text-2xl font-bold text-warning">
                              {tier.multiplier}x
                            </p>
                          )}
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-3">
                          <Label className="text-muted-foreground text-sm">المزايا</Label>
                          {isEditing && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-success hover:text-success hover:bg-success/20"
                            >
                              <Gift className="w-4 h-4 ml-1" />
                              إضافة ميزة
                            </Button>
                          )}
                        </div>
                        <div className="space-y-2">
                          {tier.benefits.map((benefit) => (
                            <div
                              key={benefit.id}
                              className="flex items-center gap-3 p-3 rounded-lg bg-muted/50 border border-border/50"
                            >
                              <div className={`flex h-8 w-8 items-center justify-center rounded-lg ${tier.gradient}`}>
                                <Star className={`h-4 w-4 ${tier.color}`} />
                              </div>
                              <div className="flex-1">
                                <p className="text-sm font-medium text-foreground">
                                  {benefit.nameAr}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  {benefit.nameEn}
                                </p>
                              </div>
                              {isEditing && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="text-destructive hover:text-destructive hover:bg-destructive/20"
                                >
                                  <X className="w-4 h-4" />
                                </Button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    {isEditing && (
                      <div className="flex gap-3 mt-6 pt-6 border-t border-border">
                        <Button className="flex-1 bg-warning hover:bg-warning/90 text-warning-foreground font-semibold">
                          <Save className="w-4 h-4 ml-2" />
                          حفظ التغييرات
                        </Button>
                        <Button
                          variant="outline"
                          className="flex-1 border-border hover:bg-muted"
                          onClick={() => setEditingTier(null)}
                        >
                          إلغاء
                        </Button>
                      </div>
                    )}

                    {index < tiers.length - 1 && (
                      <div className="absolute -bottom-3 left-1/2 -translate-x-1/2 z-10">
                        <div className="flex items-center justify-center w-12 h-12 rounded-full bg-card border-2 border-border">
                          <TrendingUp className="w-5 h-5 text-warning" />
                        </div>
                      </div>
                    )}
                  </div>
                </PremiumCard>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
