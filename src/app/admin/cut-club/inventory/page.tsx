'use client';

import { useState, useEffect } from 'react';
import {
  Package, Search, Calendar, CheckCircle2, XCircle, Clock,
  Eye, Ban
} from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import PremiumCard from '@/components/cut-club/PremiumCard';
import EmptyState from '@/components/cut-club/EmptyState';
import { TableSkeleton } from '@/components/cut-club/LoadingSkeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import TierBadge from '@/components/cut-club/TierBadge';

interface InventoryItem {
  inventoryId: number;
  clientId: number;
  clientName: string;
  clientPhone: string;
  itemNameAr: string;
  itemNameEn: string;
  voucherCode: string;
  purchaseDate: string;
  expiryDate: string | null;
  status: 'ACTIVE' | 'USED' | 'EXPIRED' | 'CANCELLED';
  usedAt: string | null;
  priceCoins: number;
  notes: string;
}

const statusConfig = {
  ACTIVE: {
    label: 'نشط',
    color: 'bg-success-soft text-success border-success/30',
    icon: CheckCircle2,
  },
  USED: {
    label: 'مستخدم',
    color: 'bg-info-soft text-info border-info/30',
    icon: CheckCircle2,
  },
  EXPIRED: {
    label: 'منتهي',
    color: 'bg-destructive-soft text-destructive border-destructive/30',
    icon: XCircle,
  },
  CANCELLED: {
    label: 'ملغي',
    color: 'bg-muted-foreground/10 text-muted-foreground border-border/30',
    icon: Ban,
  },
};

export default function InventoryPage() {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('');

  const fetchInventory = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/store/inventory');
      const data = await res.json();
      if (data.ok) setItems(data.items || []);
    } catch (error) {
      console.error('Failed to fetch inventory:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInventory();
  }, []);

  const filteredItems = items.filter((item) => {
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      if (!item.clientName.toLowerCase().includes(q) && !item.voucherCode.toLowerCase().includes(q) && !item.clientPhone.includes(q)) {
        return false;
      }
    }
    if (selectedStatus && item.status !== selectedStatus) return false;
    return true;
  });

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('ar-EG-u-nu-latn', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  const formatNumber = (num: number) => {
    return new Intl.NumberFormat('ar-EG-u-nu-latn').format(num);
  };

  return (
    <div className="min-h-full bg-background text-foreground">
      <PageHeader
        icon={Package}
        title="مخزون العملاء"
        description="عرض جميع المكافآت المشتراة وحالتها"
        gradient="from-brand-soft to-primary-soft"
      />

      <div className="px-4 sm:px-6 py-6 space-y-6">
        <PremiumCard>
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 relative">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="بحث بالعميل أو رمز القسيمة..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pr-10 bg-muted border-border"
              />
            </div>
            <Select value={selectedStatus || '_all'} onValueChange={(v) => setSelectedStatus(v === '_all' ? '' : v)}>
              <SelectTrigger className="w-full md:w-40 bg-muted border-border">
                <SelectValue placeholder="الحالة" />
              </SelectTrigger>
              <SelectContent className="bg-muted border-border">
                <SelectItem value="_all">الكل</SelectItem>
                <SelectItem value="ACTIVE">نشط</SelectItem>
                <SelectItem value="USED">مستخدم</SelectItem>
                <SelectItem value="EXPIRED">منتهي</SelectItem>
                <SelectItem value="CANCELLED">ملغي</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </PremiumCard>

        <PremiumCard noPadding>
          {loading ? (
            <div className="p-6">
              <TableSkeleton rows={8} />
            </div>
          ) : filteredItems.length === 0 ? (
            <EmptyState
              icon={Package}
              title="لا توجد عناصر"
              description="لم يتم العثور على عناصر مطابقة للبحث"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-muted/50 border-b border-border">
                  <tr>
                    <th className="px-6 py-4 text-right text-sm font-semibold text-muted-foreground">
                      العميل
                    </th>
                    <th className="px-6 py-4 text-right text-sm font-semibold text-muted-foreground">
                      المنتج
                    </th>
                    <th className="px-6 py-4 text-right text-sm font-semibold text-muted-foreground">
                      رمز القسيمة
                    </th>
                    <th className="px-6 py-4 text-right text-sm font-semibold text-muted-foreground">
                      تاريخ الشراء
                    </th>
                    <th className="px-6 py-4 text-right text-sm font-semibold text-muted-foreground">
                      تاريخ الانتهاء
                    </th>
                    <th className="px-6 py-4 text-right text-sm font-semibold text-muted-foreground">
                      الحالة
                    </th>
                    <th className="px-6 py-4 text-center text-sm font-semibold text-muted-foreground">
                      إجراءات
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredItems.map((item) => {
                    const StatusIcon = statusConfig[item.status].icon;
                    return (
                      <tr
                        key={item.inventoryId}
                        className="hover:bg-muted/30 transition-colors"
                      >
                        <td className="px-6 py-4">
                          <div>
                            <p className="font-medium text-foreground">{item.clientName}</p>
                            <p className="text-xs text-muted-foreground">{item.clientPhone}</p>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div>
                            <p className="text-sm font-medium text-foreground">
                              {item.itemNameAr}
                            </p>
                            <p className="text-xs text-muted-foreground">{item.itemNameEn}</p>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <code className="text-sm font-mono text-warning bg-warning-soft px-2 py-1 rounded">
                            {item.voucherCode}
                          </code>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-2 text-sm text-foreground">
                            <Calendar className="h-4 w-4 text-muted-foreground" />
                            {formatDate(item.purchaseDate)}
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-2 text-sm text-foreground">
                            <Clock className="h-4 w-4 text-muted-foreground" />
                            {item.expiryDate ? formatDate(item.expiryDate) : '—'}
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <Badge
                            className={`${statusConfig[item.status].color} border font-medium`}
                          >
                            <StatusIcon className="h-3 w-3 ml-1" />
                            {statusConfig[item.status].label}
                          </Badge>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center justify-center gap-2">
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled aria-label="عرض العنصر (غير متاح حاليًا)" className="min-h-11 min-w-11 text-info hover:text-info hover:bg-info/20 md:min-h-0 md:min-w-0"
                            >
                              <Eye className="w-4 h-4" />
                            </Button>
                            {item.status === 'ACTIVE' && (
                              <>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled aria-label="تأكيد استخدام العنصر (غير متاح حاليًا)" className="min-h-11 min-w-11 text-success hover:text-success hover:bg-success/20 md:min-h-0 md:min-w-0"
                                >
                                  <CheckCircle2 className="w-4 h-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled aria-label="إلغاء العنصر (غير متاح حاليًا)" className="min-h-11 min-w-11 text-destructive hover:text-destructive hover:bg-destructive/20 md:min-h-0 md:min-w-0"
                                >
                                  <Ban className="w-4 h-4" />
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </PremiumCard>
      </div>
    </div>
  );
}
