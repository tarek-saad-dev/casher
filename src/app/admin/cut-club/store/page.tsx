'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Store, Plus, Search, Edit, Power, Trash2,
  Package, Star, Clock, Image as ImageIcon, Loader2, FolderTree
} from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import PremiumCard from '@/components/cut-club/PremiumCard';
import EmptyState from '@/components/cut-club/EmptyState';
import { CardSkeleton } from '@/components/cut-club/LoadingSkeleton';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import TierBadge from '@/components/cut-club/TierBadge';
import { websiteRewardProblem, discountPercentOf, rewardEffectLabel } from '@/lib/cut-club/rewardPricingV2';

interface ApiStoreItem {
  itemId: number;
  categoryId: number;
  code: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string;
  descriptionEn: string;
  itemType: string;
  priceCoins: number;
  priceGems?: number;
  value: number | null;
  serviceId: number | null;
  productId: number | null;
  minTierCode: string | null;
  stockQuantity: number | null;
  unlimitedStock: boolean;
  expiresAfterDays: number | null;
  imageUrl: string | null;
  badgeText: string | null;
  isFeatured: boolean;
  isActive: boolean;
  sortOrder: number;
}

interface StoreCategory {
  categoryId: number;
  code: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string | null;
  descriptionEn: string | null;
  icon: string | null;
  sortOrder: number;
  isActive: boolean;
}

const itemTypeLabels: Record<string, string> = {
  DISCOUNT_AMOUNT: 'خصم مبلغ',
  DISCOUNT_PERCENT: 'خصم %',
  FREE_SERVICE: 'خدمة مجانية',
  FREE_PRODUCT: 'منتج مجاني',
  DOUBLE_POINTS: 'نقاط مضاعفة',
  BONUS_POINTS: 'نقاط إضافية',
  VIP_UPGRADE: 'ترقية VIP',
  PRIORITY_BOOKING: 'حجز أولوية',
  MYSTERY_BOX: 'صندوق غموض',
  CUSTOM: 'مخصص',
};

const itemTypeColors: Record<string, string> = {
  DISCOUNT_AMOUNT: 'bg-brand-soft text-brand border-brand/30',
  DISCOUNT_PERCENT: 'bg-brand-soft text-brand border-brand/30',
  FREE_SERVICE: 'bg-info-soft text-info border-info/30',
  FREE_PRODUCT: 'bg-success-soft text-success border-success/30',
  DOUBLE_POINTS: 'bg-warning-soft text-warning border-warning/30',
  BONUS_POINTS: 'bg-warning-soft text-warning border-warning/30',
  VIP_UPGRADE: 'bg-brand-soft text-brand border-brand/30',
  PRIORITY_BOOKING: 'bg-info-soft text-info border-info/30',
  MYSTERY_BOX: 'bg-warning-soft text-warning border-warning/30',
  CUSTOM: 'bg-muted-foreground/10 text-muted-foreground border-border/30',
};

function getStockStatus(item: ApiStoreItem): 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK' {
  if (item.unlimitedStock) return 'IN_STOCK';
  if (item.stockQuantity === null || item.stockQuantity === 0) return 'OUT_OF_STOCK';
  if (item.stockQuantity < 10) return 'LOW_STOCK';
  return 'IN_STOCK';
}

function getTierCode(tier: string | null): string {
  return tier || 'BRONZE';
}

export default function StorePage() {
  const [items, setItems] = useState<ApiStoreItem[]>([]);
  // Rewards v2 (gems price, discount on one service) is on only when the server says so.
  const [pricingV2, setPricingV2] = useState(false);
  // While box set-up is allowed, a reward with no price is a box prize only (never sold on its own).
  const [mysteryBox, setMysteryBox] = useState(false);
  const [categories, setCategories] = useState<StoreCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItemType, setSelectedItemType] = useState('');
  const [selectedTier, setSelectedTier] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('');
  const [showFeaturedOnly, setShowFeaturedOnly] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ kind: 'item'; item: ApiStoreItem } | { kind: 'category'; cat: StoreCategory } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<ApiStoreItem | null>(null);
  const [error, setError] = useState('');

  // Category management state
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [catSaving, setCatSaving] = useState(false);
  const [catError, setCatError] = useState('');
  const [editingCategory, setEditingCategory] = useState<StoreCategory | null>(null);
  const [catForm, setCatForm] = useState({
    code: '',
    nameAr: '',
    nameEn: '',
    descriptionAr: '',
    descriptionEn: '',
    icon: '',
    sortOrder: 0,
    isActive: true,
  });

  const [formData, setFormData] = useState({
    categoryId: 1,
    code: '',
    nameAr: '',
    nameEn: '',
    descriptionAr: '',
    descriptionEn: '',
    itemType: 'DISCOUNT_AMOUNT',
    priceCoins: 0,
    priceGems: 0,
    value: null as number | null,
    minTierCode: 'BRONZE' as string | null,
    serviceId: null as number | null,
    stockQuantity: null as number | null,
    unlimitedStock: false,
    expiresAfterDays: null as number | null,
    imageUrl: '',
    badgeText: '',
    isFeatured: false,
    isActive: true,
    sortOrder: 0,
  });

  const fetchItems = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [itemsRes, catsRes] = await Promise.all([
        fetch('/api/admin/store/items'),
        fetch('/api/admin/store/categories'),
      ]);
      const itemsData = await itemsRes.json();
      const catsData = await catsRes.json();
      if (itemsData.ok) { setItems(itemsData.items); setPricingV2(itemsData.pricingV2Enabled === true); setMysteryBox(itemsData.prizeOnlyRewardsEnabled === true); }
      if (catsData.ok) setCategories(catsData.categories);
    } catch {
      setError('فشل تحميل البيانات');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  // Services a free-service reward can point to: the cashier honors the voucher on that service.
  const [services, setServices] = useState<{ ProID: number; ProName: string; ProNameAr?: string | null }[]>([]);
  useEffect(() => {
    fetch('/api/services')
      .then((r) => r.json())
      .then((d) => setServices(Array.isArray(d) ? d : []))
      .catch(() => setServices([]));
  }, []);
  const serviceName = (id: number | null) => {
    const svc = id === null ? undefined : services.find((x) => x.ProID === id);
    return svc ? (svc.ProNameAr || svc.ProName) : null;
  };

  const filteredItems = items.filter((item) => {
    const q = searchQuery.toLowerCase();
    if (searchQuery && !item.nameAr.includes(searchQuery) && !item.nameEn.toLowerCase().includes(q) && !item.code.toLowerCase().includes(q)) {
      return false;
    }
    if (selectedItemType && item.itemType !== selectedItemType) return false;
    if (selectedTier && item.minTierCode !== selectedTier) return false;
    if (selectedStatus === 'ACTIVE' && !item.isActive) return false;
    if (selectedStatus === 'INACTIVE' && item.isActive) return false;
    if (showFeaturedOnly && !item.isFeatured) return false;
    return true;
  });

  const openNewItemModal = () => {
    setEditingItem(null);
    setFormData({
      categoryId: categories[0]?.categoryId || 1,
      code: '',
      nameAr: '',
      nameEn: '',
      descriptionAr: '',
      descriptionEn: '',
      itemType: 'DISCOUNT_AMOUNT',
      priceCoins: 0,
      priceGems: 0,
      value: null,
      minTierCode: 'BRONZE',
      serviceId: null,
      stockQuantity: null,
      unlimitedStock: false,
      expiresAfterDays: null,
      imageUrl: '',
      badgeText: '',
      isFeatured: false,
      isActive: true,
      sortOrder: 0,
    });
    setModalOpen(true);
  };

  const openCatModal = () => {
    setEditingCategory(null);
    setCatForm({
      code: '',
      nameAr: '',
      nameEn: '',
      descriptionAr: '',
      descriptionEn: '',
      icon: '',
      sortOrder: 0,
      isActive: true,
    });
    setCatError('');
    setCatModalOpen(true);
  };

  const openEditCategory = (cat: StoreCategory) => {
    setEditingCategory(cat);
    setCatForm({
      code: cat.code,
      nameAr: cat.nameAr,
      nameEn: cat.nameEn,
      descriptionAr: cat.descriptionAr || '',
      descriptionEn: cat.descriptionEn || '',
      icon: cat.icon || '',
      sortOrder: cat.sortOrder,
      isActive: cat.isActive,
    });
    setCatError('');
    setCatModalOpen(true);
  };

  const handleSaveCategory = async () => {
    setCatSaving(true);
    setCatError('');
    try {
      let ok = false;
      if (editingCategory) {
        const res = await fetch(`/api/admin/store/categories/${editingCategory.categoryId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(catForm),
        });
        const data = await res.json();
        ok = data.ok;
        if (!ok) setCatError(data.error || 'فشل التحديث');
      } else {
        const res = await fetch('/api/admin/store/categories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(catForm),
        });
        const data = await res.json();
        ok = data.ok;
        if (!ok) setCatError(data.error || 'فشل الإنشاء');
      }
      if (ok) {
        setCatModalOpen(false);
        fetchItems();
      }
    } catch {
      setCatError('Network error');
    } finally {
      setCatSaving(false);
    }
  };

  const handleDeleteCategory = async (cat: StoreCategory) => {
    if (busyId) return;
    setBusyId(`cat-${cat.categoryId}`);
    try {
      const res = await fetch(`/api/admin/store/categories/${cat.categoryId}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.ok) fetchItems();
    } catch {
      console.error('Delete category failed');
    } finally {
      setBusyId(null);
      setPendingDelete(null);
    }
  };

  const openEditModal = (item: ApiStoreItem) => {
    setEditingItem(item);
    setFormData({
      categoryId: item.categoryId,
      code: item.code,
      nameAr: item.nameAr,
      nameEn: item.nameEn,
      descriptionAr: item.descriptionAr,
      descriptionEn: item.descriptionEn,
      itemType: item.itemType,
      priceCoins: item.priceCoins,
      priceGems: item.priceGems ?? 0,
      value: item.value,
      minTierCode: item.minTierCode,
      serviceId: item.serviceId,
      stockQuantity: item.stockQuantity,
      unlimitedStock: item.unlimitedStock,
      expiresAfterDays: item.expiresAfterDays,
      imageUrl: item.imageUrl || '',
      badgeText: item.badgeText || '',
      isFeatured: item.isFeatured,
      isActive: item.isActive,
      sortOrder: item.sortOrder,
    });
    setModalOpen(true);
  };

  const handleSave = async () => {
    setError('');
    if (pricingV2) {
      // Same rule as the server: a reward the website sells must be one the cashier can apply.
      const problem = websiteRewardProblem(formData, { allowPrizeOnly: mysteryBox });
      if (problem) { setError(problem); return; }
    }
    // While rewards v2 is off the server refuses a gems price, so it is not sent.
    const { priceGems, ...withoutGems } = formData;
    const payload = pricingV2 ? { ...withoutGems, priceGems } : withoutGems;
    setSaving(true);
    try {
      let ok = false;
      if (editingItem) {
        const res = await fetch(`/api/admin/store/items/${editingItem.itemId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        ok = data.ok;
        if (!ok) setError(data.error || 'فشل التحديث');
      } else {
        const res = await fetch('/api/admin/store/items', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        ok = data.ok;
        if (!ok) setError(data.error || 'فشل الإنشاء');
      }
      if (ok) {
        setModalOpen(false);
        fetchItems();
      }
    } catch {
      setError('Network error');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (item: ApiStoreItem) => {
    if (busyId) return;
    setBusyId(`item-${item.itemId}`);
    try {
      const res = await fetch(`/api/admin/store/items/${item.itemId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !item.isActive }),
      });
      const data = await res.json();
      if (data.ok) fetchItems();
    } catch {
      console.error('Toggle failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: ApiStoreItem) => {
    if (busyId) return;
    setBusyId(`item-${item.itemId}`);
    try {
      const res = await fetch(`/api/admin/store/items/${item.itemId}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.ok) fetchItems();
    } catch {
      console.error('Delete failed');
    } finally {
      setBusyId(null);
      setPendingDelete(null);
    }
  };

  const formatNumber = (num: number) => new Intl.NumberFormat('ar-EG-u-nu-latn').format(num);

  return (
    <div className="min-h-full bg-background text-foreground">
      <PageHeader
        icon={Store}
        title="متجر CUT CLUB"
        description="إدارة جميع المكافآت والمنتجات المتاحة"
        gradient="from-info-soft to-primary-soft"
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={openCatModal}
              className="border-border hover:bg-muted text-foreground"
            >
              <FolderTree className="w-4 h-4 ml-2" />
              التصنيفات
            </Button>
            <Button
              onClick={openNewItemModal}
              className="bg-warning hover:bg-warning/90 text-warning-foreground font-semibold"
            >
              <Plus className="w-4 h-4 ml-2" />
              منتج جديد
            </Button>
          </div>
        }
      />

      <div className="px-4 sm:px-6 py-6 space-y-6">
        <PremiumCard>
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 relative">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="بحث بالاسم..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pr-10 bg-muted border-border"
              />
            </div>
            <Select value={selectedItemType || '_all'} onValueChange={(v) => setSelectedItemType(v === '_all' ? '' : v)}>
              <SelectTrigger className="w-full md:w-48 bg-muted border-border">
                <SelectValue placeholder="نوع المنتج" />
              </SelectTrigger>
              <SelectContent className="bg-muted border-border">
                <SelectItem value="_all">الكل</SelectItem>
                {Object.entries(itemTypeLabels).map(([key, label]) => (
                  <SelectItem key={key} value={key}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={selectedTier || '_all'} onValueChange={(v) => setSelectedTier(v === '_all' ? '' : v)}>
              <SelectTrigger className="w-full md:w-40 bg-muted border-border">
                <SelectValue placeholder="المستوى" />
              </SelectTrigger>
              <SelectContent className="bg-muted border-border">
                <SelectItem value="_all">الكل</SelectItem>
                <SelectItem value="BRONZE">BRONZE</SelectItem>
                <SelectItem value="SILVER">SILVER</SelectItem>
                <SelectItem value="GOLD">GOLD</SelectItem>
                <SelectItem value="VIP">VIP</SelectItem>
              </SelectContent>
            </Select>
            <Select value={selectedStatus || '_all'} onValueChange={(v) => setSelectedStatus(v === '_all' ? '' : v)}>
              <SelectTrigger className="w-full md:w-40 bg-muted border-border">
                <SelectValue placeholder="الحالة" />
              </SelectTrigger>
              <SelectContent className="bg-muted border-border">
                <SelectItem value="_all">الكل</SelectItem>
                <SelectItem value="ACTIVE">نشط</SelectItem>
                <SelectItem value="INACTIVE">غير نشط</SelectItem>
              </SelectContent>
            </Select>
            <div className="flex items-center gap-2">
              <Switch
                id="featured"
                checked={showFeaturedOnly}
                onCheckedChange={setShowFeaturedOnly}
              />
              <label htmlFor="featured" className="text-sm text-muted-foreground cursor-pointer whitespace-nowrap">
                مميز فقط
              </label>
            </div>
          </div>
        </PremiumCard>

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <EmptyState
            icon={Package}
            title="لا توجد منتجات"
            description="لم يتم العثور على منتجات مطابقة للبحث"
            actionLabel="إضافة منتج جديد"
            onAction={openNewItemModal}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredItems.map((item) => (
              <PremiumCard key={item.itemId} hover noPadding>
                <div className="relative">
                  {item.imageUrl ? (
                    <div className="h-48 bg-muted rounded-t-xl overflow-hidden">
                      <img loading="lazy" decoding="async"
                        src={item.imageUrl}
                        alt={item.nameAr}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  ) : (
                    <div className="h-48 bg-gradient-to-br from-muted to-card rounded-t-xl flex items-center justify-center">
                      <ImageIcon className="h-16 w-16 text-muted-foreground" />
                    </div>
                  )}

                  {item.isFeatured && item.badgeText && (
                    <div className="absolute top-3 right-3">
                      <Badge className="bg-warning text-warning-foreground font-semibold border-0">
                        <Star className="h-3 w-3 ml-1" />
                        {item.badgeText}
                      </Badge>
                    </div>
                  )}

                  {!item.isActive && (
                    <div className="absolute inset-0 bg-black/60 rounded-t-xl flex items-center justify-center">
                      <Badge className="bg-destructive text-destructive-foreground font-semibold">
                        غير نشط
                      </Badge>
                    </div>
                  )}
                </div>

                <div className="p-5 space-y-4">
                  <div>
                    <h3 className="text-lg font-bold text-foreground mb-1">{item.nameAr}</h3>
                    <p className="text-sm text-muted-foreground">{item.nameEn}</p>
                    <p className="text-xs text-muted-foreground mt-1">{item.code}</p>
                  </div>

                  <p className="text-sm text-foreground line-clamp-2">
                    {item.descriptionAr}
                  </p>

                  <div className="flex flex-wrap gap-2">
                    <Badge className={`${itemTypeColors[item.itemType] || itemTypeColors.CUSTOM} border font-medium`}>
                      {(pricingV2 && item.serviceId !== null
                        ? rewardEffectLabel(item.itemType, discountPercentOf(item.value), serviceName(item.serviceId))
                        : '') || itemTypeLabels[item.itemType] || item.itemType}
                    </Badge>
                    <TierBadge tier={getTierCode(item.minTierCode)} size="sm" />
                    {item.expiresAfterDays && (
                      <Badge variant="outline" className="text-muted-foreground border-border">
                        <Clock className="h-3 w-3 ml-1" />
                        {item.expiresAfterDays} يوم
                      </Badge>
                    )}
                    <Badge variant="outline" className={`border ${getStockStatus(item) === 'OUT_OF_STOCK' ? 'text-destructive border-destructive/40' : getStockStatus(item) === 'LOW_STOCK' ? 'text-warning border-warning/40' : 'text-success border-success/40'}`}>
                      {getStockStatus(item) === 'OUT_OF_STOCK' ? 'نفذ المخزون' : getStockStatus(item) === 'LOW_STOCK' ? 'مخزون منخفض' : 'متوفر'}
                    </Badge>
                  </div>

                  <div className="flex items-center justify-between pt-3 border-t border-border">
                    <div>
                      <p className="text-2xl font-bold text-warning">
                        {formatNumber(item.priceCoins)}
                      </p>
                      <p className="text-xs text-muted-foreground">{pricingV2 ? 'كوينز' : 'نقطة'}</p>
                      {mysteryBox && item.priceCoins <= 0 && (item.priceGems ?? 0) <= 0 && (
                        <p className="text-xs font-semibold text-brand mt-1" data-testid="store-item-prize-only">جايزة صندوق بس</p>
                      )}
                      {pricingV2 && (item.priceGems ?? 0) > 0 && (
                        <p className="text-sm font-semibold text-brand mt-1" data-testid="store-item-gems">
                          + {formatNumber(item.priceGems ?? 0)} {(item.priceGems ?? 0) === 1 ? 'جوهرة' : 'جواهر'}
                        </p>
                      )}
                    </div>
                    <div className="text-left">
                      <p className="text-sm font-semibold text-foreground">
                        {item.unlimitedStock ? '∞' : formatNumber(item.stockQuantity || 0)}
                      </p>
                      <p className="text-xs text-muted-foreground">المخزون</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openEditModal(item)}
                      className="flex-1 text-warning hover:text-warning hover:bg-warning/20"
                    >
                      <Edit className="w-4 h-4 ml-1" />
                      تعديل
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => toggleActive(item)}
                      disabled={busyId === `item-${item.itemId}`}
                      aria-label={item.isActive ? `إيقاف منتج ${item.nameAr}` : `تفعيل منتج ${item.nameAr}`}
                      className={`${
                        item.isActive
                          ? 'text-destructive hover:text-destructive hover:bg-destructive/20'
                          : 'text-success hover:text-success hover:bg-success/20'
                      }`}
                    >
                      <Power className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setPendingDelete({ kind: 'item', item })}
                      disabled={busyId === `item-${item.itemId}`}
                      aria-label={`إلغاء تنشيط منتج ${item.nameAr}`}
                      className="text-destructive hover:text-destructive hover:bg-destructive/20"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              </PremiumCard>
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={!!pendingDelete}
        title={pendingDelete?.kind === 'item'
          ? `إلغاء تنشيط منتج "${pendingDelete.item.nameAr}"؟`
          : pendingDelete ? `حذف تصنيف "${pendingDelete.cat.nameAr}"؟` : ''}
        description={pendingDelete?.kind === 'item'
          ? 'سيختفي المنتج من المتجر ولن يستطيع العملاء استبداله.'
          : 'سيتم حذف هذا التصنيف نهائيًا.'}
        confirmLabel={pendingDelete?.kind === 'item' ? 'إلغاء التنشيط' : 'حذف'}
        destructive
        confirming={busyId !== null}
        onConfirm={() => {
          if (!pendingDelete) return;
          if (pendingDelete.kind === 'item') void handleDelete(pendingDelete.item);
          else void handleDeleteCategory(pendingDelete.cat);
        }}
        onCancel={() => setPendingDelete(null)}
      />

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              {editingItem ? 'تعديل منتج' : 'منتج جديد'}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {editingItem ? 'تعديل تفاصيل المنتج' : 'إضافة منتج جديد إلى المتجر'}
            </DialogDescription>
          </DialogHeader>

          {error && (
            <div className="p-3 rounded-lg bg-destructive-soft border border-destructive/30 text-destructive text-sm">
              {error}
            </div>
          )}

          <div className="space-y-4 py-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>الكود</Label>
                <Input
                  value={formData.code}
                  onChange={(e) => setFormData({ ...formData, code: e.target.value })}
                  placeholder="DISC-50"
                  className="bg-muted border-border"
                />
              </div>
              <div className="space-y-2">
                <Label>{pricingV2 ? 'السعر (كوينز)' : 'السعر (نقاط)'}</Label>
                <Input
                  type="number" inputMode="decimal"
                  value={formData.priceCoins}
                  onChange={(e) => setFormData({ ...formData, priceCoins: parseFloat(e.target.value) || 0 })}
                  placeholder="500"
                  className="bg-muted border-border"
                />
              </div>
            </div>

            {pricingV2 && (
              <div className="space-y-2">
                <Label>السعر (جواهر)</Label>
                <Input
                  type="number" inputMode="numeric"
                  value={formData.priceGems}
                  onChange={(e) => setFormData({ ...formData, priceGems: parseInt(e.target.value, 10) || 0 })}
                  placeholder="0"
                  className="bg-muted border-border"
                  data-testid="store-item-price-gems"
                />
                <p className="text-xs text-muted-foreground">
                  سيبها 0 لو المكافأة بالكوينز بس. ممكن تبقى بالجواهر بس، أو كوينز وجواهر مع بعض. صرف الجواهر مبينزلش مستوى العميل.
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>الاسم بالعربية</Label>
                <Input
                  value={formData.nameAr}
                  onChange={(e) => setFormData({ ...formData, nameAr: e.target.value })}
                  placeholder="تسريحة مجانية"
                  className="bg-muted border-border"
                />
              </div>
              <div className="space-y-2">
                <Label>الاسم بالإنجليزية</Label>
                <Input
                  value={formData.nameEn}
                  onChange={(e) => setFormData({ ...formData, nameEn: e.target.value })}
                  placeholder="Free Styling"
                  className="bg-muted border-border"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>الوصف بالعربية</Label>
                <Textarea
                  value={formData.descriptionAr}
                  onChange={(e) => setFormData({ ...formData, descriptionAr: e.target.value })}
                  placeholder="وصف المنتج..."
                  className="bg-muted border-border"
                  rows={3}
                />
              </div>
              <div className="space-y-2">
                <Label>الوصف بالإنجليزية</Label>
                <Textarea
                  value={formData.descriptionEn}
                  onChange={(e) => setFormData({ ...formData, descriptionEn: e.target.value })}
                  placeholder="Product description..."
                  className="bg-muted border-border"
                  rows={3}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>التصنيف</Label>
                <Select value={String(formData.categoryId)} onValueChange={(v) => setFormData({ ...formData, categoryId: parseInt(v) })}>
                  <SelectTrigger className="bg-muted border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-muted border-border">
                    {categories.map((cat) => (
                      <SelectItem key={cat.categoryId} value={String(cat.categoryId)}>{cat.nameAr}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>نوع المنتج</Label>
                <Select value={formData.itemType} onValueChange={(v) => setFormData({ ...formData, itemType: v })}>
                  <SelectTrigger className="bg-muted border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-muted border-border">
                    {Object.entries(itemTypeLabels).map(([key, label]) => (
                      <SelectItem key={key} value={key}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
              <div className="space-y-2">
                <Label>الحد الأدنى للمستوى</Label>
                <Select value={formData.minTierCode || 'BRONZE'} onValueChange={(v) => setFormData({ ...formData, minTierCode: v })}>
                  <SelectTrigger className="bg-muted border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-muted border-border">
                    <SelectItem value="BRONZE">BRONZE</SelectItem>
                    <SelectItem value="SILVER">SILVER</SelectItem>
                    <SelectItem value="GOLD">GOLD</SelectItem>
                    <SelectItem value="VIP">VIP</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>مدة الصلاحية (أيام)</Label>
                <Input
                  type="number" inputMode="decimal"
                  value={formData.expiresAfterDays ?? ''}
                  onChange={(e) => setFormData({ ...formData, expiresAfterDays: e.target.value ? parseInt(e.target.value) : null })}
                  placeholder="30"
                  className="bg-muted border-border"
                />
              </div>
              <div className="space-y-2">
                <Label>{pricingV2 && formData.itemType === 'DISCOUNT_PERCENT' ? 'نسبة الخصم %' : 'القيمة (اختياري)'}</Label>
                <Input
                  type="number" inputMode="decimal"
                  value={formData.value ?? ''}
                  onChange={(e) => setFormData({ ...formData, value: e.target.value ? parseFloat(e.target.value) : null })}
                  placeholder="20"
                  className="bg-muted border-border"
                />
              </div>
            </div>

            {(formData.itemType === 'FREE_SERVICE' || (pricingV2 && formData.itemType === 'DISCOUNT_PERCENT')) && (
              <div className="space-y-2">
                <Label>{formData.itemType === 'DISCOUNT_PERCENT' ? 'الخدمة اللي عليها الخصم' : 'الخدمة اللي المكافأة بتديها'}</Label>
                <Select
                  value={formData.serviceId ? String(formData.serviceId) : ''}
                  onValueChange={(v) => setFormData({ ...formData, serviceId: v ? parseInt(v) : null })}
                >
                  <SelectTrigger className="bg-muted border-border">
                    <SelectValue placeholder="اختار الخدمة" />
                  </SelectTrigger>
                  <SelectContent className="bg-muted border-border max-h-72">
                    {services.map((svc) => (
                      <SelectItem key={svc.ProID} value={String(svc.ProID)}>{svc.ProNameAr || svc.ProName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {formData.itemType === 'DISCOUNT_PERCENT'
                    ? 'الكاشير بيطبّق الخصم على الخدمة دي بس، ولازم تكون في الفاتورة.'
                    : 'من غير خدمة، المكافأة مش هتتباع على الموقع. الكاشير بيطبّق القسيمة على الخدمة دي ويخليها ببلاش.'}
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>المخزون</Label>
                <Input
                  type="number" inputMode="decimal"
                  value={formData.stockQuantity ?? ''}
                  onChange={(e) => setFormData({ ...formData, stockQuantity: e.target.value ? parseInt(e.target.value) : null })}
                  placeholder="50"
                  className="bg-muted border-border"
                />
              </div>
              <div className="space-y-2">
                <Label>رابط الصورة (اختياري)</Label>
                <Input
                  value={formData.imageUrl}
                  onChange={(e) => setFormData({ ...formData, imageUrl: e.target.value })}
                  placeholder="https://..."
                  className="bg-muted border-border"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>نص الشارة (اختياري)</Label>
              <Input
                value={formData.badgeText}
                onChange={(e) => setFormData({ ...formData, badgeText: e.target.value })}
                placeholder="الأكثر شعبية"
                className="bg-muted border-border"
              />
            </div>

            <div className="flex items-center justify-between p-4 rounded-lg bg-muted/50 border border-border">
              <div>
                <Label>مخزون غير محدود</Label>
                <p className="text-xs text-muted-foreground">لا يوجد حد للمخزون. مكافآت CUT CLUB مبتتباعش على الموقع غير بمخزون محدد.</p>
              </div>
              <Switch
                checked={formData.unlimitedStock}
                onCheckedChange={(v) => setFormData({ ...formData, unlimitedStock: v })}
              />
            </div>

            <div className="flex items-center justify-between p-4 rounded-lg bg-muted/50 border border-border">
              <div>
                <Label>مميز</Label>
                <p className="text-xs text-muted-foreground">عرض في القائمة المميزة</p>
              </div>
              <Switch
                checked={formData.isFeatured}
                onCheckedChange={(v) => setFormData({ ...formData, isFeatured: v })}
              />
            </div>

            <div className="flex items-center justify-between p-4 rounded-lg bg-muted/50 border border-border">
              <div>
                <Label>نشط</Label>
                <p className="text-xs text-muted-foreground">متاح للشراء</p>
              </div>
              <Switch
                checked={formData.isActive}
                onCheckedChange={(v) => setFormData({ ...formData, isActive: v })}
              />
            </div>

            <div className="flex gap-3 pt-4">
              <Button
                onClick={handleSave}
                disabled={saving}
                className="flex-1 bg-warning hover:bg-warning/90 text-warning-foreground font-semibold"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : null}
                {editingItem ? 'حفظ التغييرات' : 'إضافة المنتج'}
              </Button>
              <Button
                variant="outline"
                className="flex-1 border-border hover:bg-muted"
                onClick={() => setModalOpen(false)}
              >
                إلغاء
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={catModalOpen} onOpenChange={setCatModalOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              {editingCategory ? 'تعديل التصنيف' : 'تصنيف جديد'}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              إدارة تصنيفات متجر CUT CLUB
            </DialogDescription>
          </DialogHeader>

          {catError && (
            <div className="p-3 rounded-lg bg-destructive-soft border border-destructive/30 text-destructive text-sm">
              {catError}
            </div>
          )}

          <div className="space-y-4 py-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>الكود</Label>
                <Input value={catForm.code} onChange={(e) => setCatForm({ ...catForm, code: e.target.value })} placeholder="CAT-001" className="bg-muted border-border" />
              </div>
              <div className="space-y-2">
                <Label>الترتيب</Label>
                <Input type="number" inputMode="decimal" value={catForm.sortOrder} onChange={(e) => setCatForm({ ...catForm, sortOrder: parseInt(e.target.value) || 0 })} className="bg-muted border-border" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>الاسم بالعربية</Label>
                <Input value={catForm.nameAr} onChange={(e) => setCatForm({ ...catForm, nameAr: e.target.value })} placeholder="الاسم العربي" className="bg-muted border-border" />
              </div>
              <div className="space-y-2">
                <Label>الاسم بالإنجليزية</Label>
                <Input value={catForm.nameEn} onChange={(e) => setCatForm({ ...catForm, nameEn: e.target.value })} placeholder="English name" className="bg-muted border-border" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>الوصف بالعربية</Label>
                <Input value={catForm.descriptionAr} onChange={(e) => setCatForm({ ...catForm, descriptionAr: e.target.value })} placeholder="..." className="bg-muted border-border" />
              </div>
              <div className="space-y-2">
                <Label>الوصف بالإنجليزية</Label>
                <Input value={catForm.descriptionEn} onChange={(e) => setCatForm({ ...catForm, descriptionEn: e.target.value })} placeholder="..." className="bg-muted border-border" />
              </div>
            </div>
            <div className="space-y-2">
              <Label>الأيقونة (اسم الأيقونة)</Label>
              <Input value={catForm.icon} onChange={(e) => setCatForm({ ...catForm, icon: e.target.value })} placeholder="Gift" className="bg-muted border-border" />
            </div>
            <div className="flex items-center justify-between p-4 rounded-lg bg-muted/50 border border-border">
              <div>
                <Label>نشط</Label>
                <p className="text-xs text-muted-foreground">متاح في المتجر</p>
              </div>
              <Switch checked={catForm.isActive} onCheckedChange={(v) => setCatForm({ ...catForm, isActive: v })} />
            </div>

            <div className="flex gap-3 pt-2">
              <Button onClick={handleSaveCategory} disabled={catSaving} className="flex-1 bg-warning hover:bg-warning/90 text-warning-foreground font-semibold">
                {catSaving ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : null}
                {editingCategory ? 'حفظ التغييرات' : 'إنشاء التصنيف'}
              </Button>
              <Button variant="outline" className="flex-1 border-border hover:bg-muted" onClick={() => setCatModalOpen(false)}>
                إلغاء
              </Button>
            </div>
          </div>

          {categories.length > 0 && (
            <div className="border-t border-border pt-4 mt-2">
              <h3 className="text-sm font-bold text-muted-foreground mb-3">التصنيفات الحالية</h3>
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {categories.map((cat) => (
                  <div key={cat.categoryId} className="flex items-center justify-between p-3 rounded-lg bg-muted/50 border border-border">
                    <div>
                      <p className="text-sm font-medium text-foreground">{cat.nameAr}</p>
                      <p className="text-xs text-muted-foreground">{cat.code} · {cat.isActive ? 'نشط' : 'غير نشط'}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="sm" onClick={() => openEditCategory(cat)} aria-label={`تعديل تصنيف ${cat.nameAr}`} className="text-warning hover:bg-warning/20 min-h-11 min-w-11 md:h-8 md:w-8 md:min-h-0 md:min-w-0 p-0">
                        <Edit className="w-4 h-4" />
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setPendingDelete({ kind: 'category', cat })} disabled={busyId === `cat-${cat.categoryId}`} aria-label={`حذف تصنيف ${cat.nameAr}`} className="text-destructive hover:bg-destructive/20 min-h-11 min-w-11 md:h-8 md:w-8 md:min-h-0 md:min-w-0 p-0">
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
