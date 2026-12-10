'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { isMysteryBoxType, ordinaryCatalogOptions } from './catalog-item-policy';
import {
  Store, Plus, Search, Edit, Power, Trash2,
  Package, Star, Clock, Image as ImageIcon, Loader2, FolderTree, RefreshCw
} from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import PremiumCard from '@/components/cut-club/PremiumCard';
import EmptyState from '@/components/cut-club/EmptyState';
import { CardSkeleton } from '@/components/cut-club/LoadingSkeleton';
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
  VIP_UPGRADE: 'bg-primary-soft text-primary border-primary/30',
  PRIORITY_BOOKING: 'bg-info-soft text-info border-info/30',
  MYSTERY_BOX: 'bg-warning-soft text-warning border-warning/30',
  CUSTOM: 'bg-surface-muted text-muted-foreground border-border',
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

const positiveId = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 2147483647;
const integer = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 2147483647;
const decimal = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER / 100;
const nullable = (v: unknown, check: (v: unknown) => boolean) => v === null || check(v);
const string = (v: unknown) => typeof v === 'string';
const bool = (v: unknown) => typeof v === 'boolean';
const bounded = (v: string, max: number) => v.trim().length > 0 && v.length <= max;
function validCatalog(items: unknown, categories: unknown): boolean {
  if (!Array.isArray(items) || !Array.isArray(categories)) return false;
  return categories.every(c => c && positiveId(c.categoryId) && string(c.code) && string(c.nameAr) && string(c.nameEn) &&
    nullable(c.descriptionAr, string) && nullable(c.descriptionEn, string) && nullable(c.icon, string) &&
    Number.isSafeInteger(c.sortOrder) && bool(c.isActive)) &&
    items.every(i => i && positiveId(i.itemId) && positiveId(i.categoryId) &&
      string(i.code) && string(i.nameAr) && string(i.nameEn) && string(i.itemType) && decimal(i.priceCoins) &&
      nullable(i.descriptionAr, string) && nullable(i.descriptionEn, string) && nullable(i.value, decimal) &&
      nullable(i.minTierCode, string) && nullable(i.stockQuantity, integer) && nullable(i.expiresAfterDays, integer) &&
      nullable(i.imageUrl, string) && nullable(i.badgeText, string) && bool(i.unlimitedStock) &&
      bool(i.isFeatured) && bool(i.isActive) && Number.isSafeInteger(i.sortOrder)) &&
    new Set(items.map(i => i.itemId)).size === items.length &&
    new Set(categories.map(c => c.categoryId)).size === categories.length;
}

export default function StorePage() {
  const [items, setItems] = useState<ApiStoreItem[]>([]);
  const [categories, setCategories] = useState<StoreCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItemType, setSelectedItemType] = useState('');
  const [selectedTier, setSelectedTier] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('');
  const [showFeaturedOnly, setShowFeaturedOnly] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ApiStoreItem | null>(null);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [ready, setReady] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const readyRef = useRef(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  const readRef = useRef<AbortController | null>(null);
  const blocked = !ready || loading || actionBusy;
  const beginMutation = () => {
    if (lock.current || !readyRef.current) return false;
    lock.current = true;
    setActionBusy(true);
    setNotice('');
    return true;
  };
  const finishMutation = () => {
    lock.current = false;
    if (mounted.current) setActionBusy(false);
  };
  const uncertain = () => {
    readyRef.current = false; setReady(false);
    setLoadError('نتيجة الإجراء غير مؤكدة. أغلق أي نافذة مفتوحة وحدّث القائمة قبل إعادة المحاولة.');
  };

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
    value: null as number | null,
    minTierCode: 'BRONZE' as string | null,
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
    readRef.current?.abort();
    const controller = new AbortController();
    readRef.current = controller;
    readyRef.current = false;
    setReady(false); setLoading(true); setLoadError('');
    setItems([]); setCategories([]);
    try {
      const [itemsRes, catsRes] = await Promise.all([
        fetch('/api/admin/store/items', { cache: 'no-store', signal: controller.signal }),
        fetch('/api/admin/store/categories', { cache: 'no-store', signal: controller.signal }),
      ]);
      const [itemsData, catsData] = await Promise.all([itemsRes.json(), catsRes.json()]);
      if (!itemsRes.ok || !catsRes.ok || itemsData?.ok !== true || catsData?.ok !== true ||
        !validCatalog(itemsData.items, catsData.categories)) throw Error('INVALID_CATALOG');
      if (controller.signal.aborted || !mounted.current) return;
      setItems(itemsData.items); setCategories(catsData.categories);
      readyRef.current = true; setReady(true);
    } catch {
      if (!controller.signal.aborted && mounted.current) setLoadError('تعذر التحقق من المنتجات والتصنيفات. أعد تحميل القائمة.');
    } finally {
      if (!controller.signal.aborted && mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void fetchItems();
    return () => { mounted.current = false; readyRef.current = false; readRef.current?.abort(); };
  }, [fetchItems]);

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
    if (!readyRef.current || lock.current || categories.length === 0) return;
    setError('');
    setEditingItem(null);
    setFormData({
      categoryId: categories[0].categoryId,
      code: '',
      nameAr: '',
      nameEn: '',
      descriptionAr: '',
      descriptionEn: '',
      itemType: 'DISCOUNT_AMOUNT',
      priceCoins: 0,
      value: null,
      minTierCode: 'BRONZE',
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
    if (!readyRef.current || lock.current) return;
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
    if (!readyRef.current || lock.current) return;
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

  const categoryValid = bounded(catForm.code, 50) && bounded(catForm.nameAr, 200) && bounded(catForm.nameEn, 200) &&
    catForm.descriptionAr.length <= 500 && catForm.descriptionEn.length <= 500 && catForm.icon.length <= 100 && integer(catForm.sortOrder);
  const handleSaveCategory = async () => {
    if (!categoryValid || !beginMutation()) return;
    setCatSaving(true); setCatError('');
    try {
      const res = await fetch(editingCategory ? `/api/admin/store/categories/${editingCategory.categoryId}` : '/api/admin/store/categories', {
        method: editingCategory ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(catForm),
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true || !positiveId(data.category?.categoryId) ||
        (editingCategory && data.category.categoryId !== editingCategory.categoryId)) throw Error('UNCONFIRMED');
      if (!mounted.current) return;
      setCatModalOpen(false); setNotice('تم حفظ التصنيف.');
      await fetchItems();
    } catch {
      if (mounted.current) { uncertain(); setCatError('لم يتم تأكيد حفظ التصنيف. أغلق النافذة وحدّث القائمة قبل تكرار الحفظ.'); }
    } finally { if (mounted.current) setCatSaving(false); finishMutation(); }
  };

  const handleDeleteCategory = async (cat: StoreCategory) => {
    if (!readyRef.current || lock.current || !confirm('إلغاء تنشيط التصنيف «' + cat.nameAr + '»؟')) return;
    if (!beginMutation()) return;
    try {
      const res = await fetch(`/api/admin/store/categories/${cat.categoryId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || data?.ok !== true) throw Error('UNCONFIRMED');
      if (!mounted.current) return;
      setCatModalOpen(false); setNotice('تم إلغاء تنشيط التصنيف.');
      await fetchItems();
    } catch { if (mounted.current) { uncertain(); setCatError('لم يتم تأكيد إلغاء التنشيط. أغلق النافذة وحدّث القائمة.'); } }
    finally { finishMutation(); }
  };

  const openEditModal = (item: ApiStoreItem) => {
    if (isMysteryBoxType(item.itemType)) return;
    if (!readyRef.current || lock.current) return;
    setError('');
    setEditingItem(item);
    setFormData({
      categoryId: item.categoryId,
      code: item.code,
      nameAr: item.nameAr,
      nameEn: item.nameEn,
      descriptionAr: item.descriptionAr ?? '',
      descriptionEn: item.descriptionEn ?? '',
      itemType: item.itemType,
      priceCoins: item.priceCoins,
      value: item.value,
      minTierCode: item.minTierCode,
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

  const itemValid = bounded(formData.code, 50) && bounded(formData.nameAr, 200) && bounded(formData.nameEn, 200) &&
    !isMysteryBoxType(formData.itemType) && !isMysteryBoxType(editingItem?.itemType) &&
    categories.some(cat => cat.categoryId === formData.categoryId) && Object.prototype.hasOwnProperty.call(itemTypeLabels, formData.itemType) &&
    decimal(formData.priceCoins) && nullable(formData.value, decimal) && nullable(formData.stockQuantity, integer) &&
    nullable(formData.expiresAfterDays, integer) && integer(formData.sortOrder) &&
    formData.descriptionAr.length <= 500 && formData.descriptionEn.length <= 500 &&
    formData.imageUrl.length <= 500 && formData.badgeText.length <= 100;
  const handleSave = async () => {
    if (!itemValid || !beginMutation()) return;
    setSaving(true); setError('');
    try {
      const res = await fetch(editingItem ? `/api/admin/store/items/${editingItem.itemId}` : '/api/admin/store/items', {
        method: editingItem ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true || !positiveId(data.item?.itemId) ||
        (editingItem && data.item.itemId !== editingItem.itemId)) throw Error('UNCONFIRMED');
      if (!mounted.current) return;
      setModalOpen(false); setNotice('تم حفظ المنتج.');
      await fetchItems();
    } catch {
      if (mounted.current) { uncertain(); setError('لم يتم تأكيد حفظ المنتج. أغلق النافذة وحدّث القائمة قبل تكرار الحفظ.'); }
    } finally { if (mounted.current) setSaving(false); finishMutation(); }
  };

  const toggleActive = async (item: ApiStoreItem) => {
    if (isMysteryBoxType(item.itemType)) return;
    if (!readyRef.current || lock.current || !confirm((item.isActive ? 'إلغاء تنشيط' : 'تنشيط') + ' المنتج «' + item.nameAr + '»؟')) return;
    if (!beginMutation()) return;
    try {
      const res = await fetch(`/api/admin/store/items/${item.itemId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !item.isActive }),
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true || data.item?.itemId !== item.itemId || data.item.isActive !== !item.isActive) throw Error('UNCONFIRMED');
      if (!mounted.current) return;
      setNotice(item.isActive ? 'تم إلغاء تنشيط المنتج.' : 'تم تنشيط المنتج.');
      await fetchItems();
    } catch { if (mounted.current) uncertain(); }
    finally { finishMutation(); }
  };

  const handleDelete = async (item: ApiStoreItem) => {
    if (isMysteryBoxType(item.itemType)) return;
    if (!readyRef.current || lock.current || !confirm('إلغاء تنشيط المنتج «' + item.nameAr + '»؟')) return;
    if (!beginMutation()) return;
    try {
      const res = await fetch(`/api/admin/store/items/${item.itemId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || data?.ok !== true) throw Error('UNCONFIRMED');
      if (!mounted.current) return;
      setNotice('تم إلغاء تنشيط المنتج.');
      await fetchItems();
    } catch { if (mounted.current) uncertain(); }
    finally { finishMutation(); }
  };

  const formatNumber = (num: number) => new Intl.NumberFormat('ar-EG').format(num);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PageHeader
        icon={Store}
        title="متجر CUT CLUB"
        description="إدارة جميع المكافآت والمنتجات المتاحة"
        gradient="bg-brand-soft"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/admin/cut-club/mystery-boxes" className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm text-foreground hover:bg-surface-muted">
              <Package className="h-4 w-4" aria-hidden="true" /> إدارة صناديق الغموض
            </Link>
            <Button variant="outline" disabled={loading || actionBusy || modalOpen || catModalOpen}
              onClick={() => { if (!lock.current) void fetchItems(); }} className="min-h-11">
              <RefreshCw className="w-4 h-4 ml-2" aria-hidden="true" /> تحديث المتجر
            </Button>
            <Button
              variant="outline"
              disabled={blocked}
              onClick={openCatModal}
              className="border-border hover:bg-surface-muted text-foreground"
            >
              <FolderTree className="w-4 h-4 ml-2" />
              التصنيفات
            </Button>
            <Button
              disabled={blocked || categories.length === 0}
              onClick={openNewItemModal}
              className="bg-primary hover:bg-primary-hover text-primary-foreground font-semibold"
            >
              <Plus className="w-4 h-4 ml-2" />
              منتج جديد
            </Button>
          </div>
        }
      />

      <div className="px-4 sm:px-6 py-6 space-y-6">
        {notice && <p role="status" className="rounded-xl border border-success/30 bg-success-soft p-3 text-sm text-success">{notice}</p>}
        {loadError && <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive-soft p-3 text-sm text-destructive">{loadError}</div>}
        {ready && categories.length === 0 && <p className="rounded-xl border border-border bg-card p-3 text-sm">أنشئ تصنيفًا أولًا قبل إضافة منتج.</p>}
        <PremiumCard>
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 relative">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                aria-label="بحث في المنتجات" placeholder="بحث بالاسم..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pr-10 bg-surface-muted border-border"
              />
            </div>
            <Select value={selectedItemType || '_all'} onValueChange={(v) => setSelectedItemType(v === '_all' ? '' : v)}>
              <SelectTrigger aria-label="نوع المنتج" className="w-full md:w-48 bg-surface-muted border-border">
                <SelectValue placeholder="نوع المنتج" />
              </SelectTrigger>
              <SelectContent className="bg-surface-muted border-border">
                <SelectItem value="_all">الكل</SelectItem>
                {Object.entries(itemTypeLabels).map(([key, label]) => (
                  <SelectItem key={key} value={key}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={selectedTier || '_all'} onValueChange={(v) => setSelectedTier(v === '_all' ? '' : v)}>
              <SelectTrigger className="w-full md:w-40 bg-surface-muted border-border">
                <SelectValue placeholder="المستوى" />
              </SelectTrigger>
              <SelectContent className="bg-surface-muted border-border">
                <SelectItem value="_all">الكل</SelectItem>
                <SelectItem value="BRONZE">BRONZE</SelectItem>
                <SelectItem value="SILVER">SILVER</SelectItem>
                <SelectItem value="GOLD">GOLD</SelectItem>
                <SelectItem value="VIP">VIP</SelectItem>
              </SelectContent>
            </Select>
            <Select value={selectedStatus || '_all'} onValueChange={(v) => setSelectedStatus(v === '_all' ? '' : v)}>
              <SelectTrigger className="w-full md:w-40 bg-surface-muted border-border">
                <SelectValue placeholder="الحالة" />
              </SelectTrigger>
              <SelectContent className="bg-surface-muted border-border">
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
        ) : !ready ? (
          <p className="text-sm text-muted-foreground">بيانات المتجر غير مؤكدة. لن تتاح إجراءات الإدارة قبل تحميلها.</p>
        ) : filteredItems.length === 0 ? (
          <EmptyState
            icon={Package}
            title={items.length === 0 ? 'لا توجد منتجات' : 'لا توجد نتائج مطابقة للفلاتر'}
            description={items.length === 0 ? 'لم تُسجّل منتجات في القائمة الحالية.' : 'غيّر فلاتر البحث لعرض منتجات أخرى.'}
            actionLabel={categories.length > 0 && !blocked ? 'إضافة منتج جديد' : undefined}
            onAction={categories.length > 0 && !blocked ? openNewItemModal : undefined}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredItems.map((item) => (
              <PremiumCard key={item.itemId} hover noPadding>
                <div className="relative">
                  {item.imageUrl ? (
                    <div className="h-48 bg-surface-muted rounded-t-xl overflow-hidden">
                      <img
                        src={item.imageUrl}
                        alt={item.nameAr}
                        loading="lazy" decoding="async"
                        className="w-full h-full object-cover"
                      />
                    </div>
                  ) : (
                    <div className="h-48 bg-surface-muted rounded-t-xl flex items-center justify-center">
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
                    <Badge className={`${Object.prototype.hasOwnProperty.call(itemTypeColors, item.itemType) ? itemTypeColors[item.itemType] : itemTypeColors.CUSTOM} border font-medium`}>
                      {Object.prototype.hasOwnProperty.call(itemTypeLabels, item.itemType) ? itemTypeLabels[item.itemType] : item.itemType}
                    </Badge>
                    <TierBadge tier={getTierCode(item.minTierCode)} size="sm" />
                    {item.expiresAfterDays && (
                      <Badge variant="outline" className="text-muted-foreground border-border">
                        <Clock className="h-3 w-3 ml-1" />
                        {item.expiresAfterDays} يوم
                      </Badge>
                    )}
                    <Badge variant="outline" className={`border ${getStockStatus(item) === 'OUT_OF_STOCK' ? 'text-destructive border-destructive/30' : getStockStatus(item) === 'LOW_STOCK' ? 'text-warning border-warning/30' : 'text-success border-success/30'}`}>
                      {getStockStatus(item) === 'OUT_OF_STOCK' ? 'نفذ المخزون' : getStockStatus(item) === 'LOW_STOCK' ? 'مخزون منخفض' : 'متوفر'}
                    </Badge>
                  </div>

                  <div className="flex items-center justify-between pt-3 border-t border-border">
                    <div>
                      <p className="text-2xl font-bold text-warning">
                        {formatNumber(item.priceCoins)}
                      </p>
                      <p className="text-xs text-muted-foreground">نقطة</p>
                    </div>
                    <div className="text-left">
                      <p className="text-sm font-semibold text-foreground">
                        {item.unlimitedStock ? '∞' : formatNumber(item.stockQuantity || 0)}
                      </p>
                      <p className="text-xs text-muted-foreground">المخزون</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-2">
                    {isMysteryBoxType(item.itemType) ? (
                      <Link href="/admin/cut-club/mystery-boxes" className="inline-flex min-h-11 flex-1 items-center justify-center rounded-md border border-border px-3 text-sm text-warning hover:bg-warning-soft">
                        إدارة الصندوق
                      </Link>
                    ) : <>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={blocked}
                      onClick={() => openEditModal(item)}
                      className="min-h-11 flex-1 text-warning hover:text-warning hover:bg-warning-soft"
                    >
                      <Edit className="w-4 h-4 ml-1" />
                      تعديل
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={blocked}
                      aria-label={(item.isActive ? "إلغاء تنشيط " : "تنشيط ") + item.nameAr}
                      onClick={() => toggleActive(item)}
                      className={`min-h-11 min-w-11 ${
                        item.isActive
                          ? 'text-destructive hover:text-destructive hover:bg-destructive-soft'
                          : 'text-success hover:text-success hover:bg-success-soft'
                      }`}
                    >
                      <Power className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={blocked || !item.isActive}
                      aria-label={"إلغاء تنشيط المنتج " + item.nameAr}
                      onClick={() => handleDelete(item)}
                      className="min-h-11 min-w-11 text-destructive hover:text-destructive hover:bg-destructive-soft"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                    </>}
                  </div>
                </div>
              </PremiumCard>
            ))}
          </div>
        )}
      </div>

      <Dialog open={modalOpen} onOpenChange={open => { if (!lock.current) setModalOpen(open); }}>
        <DialogContent showCloseButton={!actionBusy} className="bg-card border-border text-foreground sm:max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              {editingItem ? 'تعديل منتج' : 'منتج جديد'}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {editingItem ? 'تعديل تفاصيل المنتج' : 'إضافة منتج جديد إلى المتجر'}
            </DialogDescription>
          </DialogHeader>

          {error && (
            <div role="alert" className="p-3 rounded-lg bg-destructive-soft border border-destructive/30 text-destructive text-sm">
              {error}
            </div>
          )}

          <fieldset disabled={actionBusy || !ready} className="min-w-0 space-y-4 py-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>الكود</Label>
                <Input
                  aria-label="الكود" value={formData.code}
                  onChange={(e) => setFormData({ ...formData, code: e.target.value })}
                  placeholder="DISC-50"
                  className="bg-surface-muted border-border"
                />
              </div>
              <div className="space-y-2">
                <Label>السعر (نقاط)</Label>
                <Input
                  type="number"
                  aria-label="السعر (نقاط)" value={Number.isNaN(formData.priceCoins) ? "" : formData.priceCoins}
                  onChange={(e) => setFormData({ ...formData, priceCoins: e.target.value === "" ? Number.NaN : Number(e.target.value) })}
                  placeholder="500"
                  className="bg-surface-muted border-border"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>الاسم بالعربية</Label>
                <Input
                  aria-label="الاسم بالعربية" value={formData.nameAr}
                  onChange={(e) => setFormData({ ...formData, nameAr: e.target.value })}
                  placeholder="تسريحة مجانية"
                  className="bg-surface-muted border-border"
                />
              </div>
              <div className="space-y-2">
                <Label>الاسم بالإنجليزية</Label>
                <Input
                  aria-label="الاسم بالإنجليزية" value={formData.nameEn}
                  onChange={(e) => setFormData({ ...formData, nameEn: e.target.value })}
                  placeholder="Free Styling"
                  className="bg-surface-muted border-border"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>الوصف بالعربية</Label>
                <Textarea
                  aria-label="الوصف بالعربية" value={formData.descriptionAr}
                  onChange={(e) => setFormData({ ...formData, descriptionAr: e.target.value })}
                  placeholder="وصف المنتج..."
                  className="bg-surface-muted border-border"
                  rows={3}
                />
              </div>
              <div className="space-y-2">
                <Label>الوصف بالإنجليزية</Label>
                <Textarea
                  aria-label="الوصف بالإنجليزية" value={formData.descriptionEn}
                  onChange={(e) => setFormData({ ...formData, descriptionEn: e.target.value })}
                  placeholder="Product description..."
                  className="bg-surface-muted border-border"
                  rows={3}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>التصنيف</Label>
                <Select disabled={blocked} value={String(formData.categoryId)} onValueChange={(v) => setFormData({ ...formData, categoryId: parseInt(v) })}>
                  <SelectTrigger aria-label="التصنيف" className="bg-surface-muted border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-surface-muted border-border">
                    {categories.map((cat) => (
                      <SelectItem key={cat.categoryId} value={String(cat.categoryId)}>{cat.nameAr}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>نوع المنتج</Label>
                <Select disabled={blocked} value={formData.itemType} onValueChange={(v) => setFormData({ ...formData, itemType: v })}>
                  <SelectTrigger aria-label="نوع المنتج" className="bg-surface-muted border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-surface-muted border-border">
                    {ordinaryCatalogOptions(itemTypeLabels).map(([key, label]) => (
                      <SelectItem key={key} value={key}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <Label>الحد الأدنى للمستوى</Label>
                <Select disabled={blocked} value={formData.minTierCode || 'BRONZE'} onValueChange={(v) => setFormData({ ...formData, minTierCode: v })}>
                  <SelectTrigger aria-label="الحد الأدنى للمستوى" className="bg-surface-muted border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-surface-muted border-border">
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
                  type="number"
                  aria-label="مدة الصلاحية (أيام)" value={formData.expiresAfterDays ?? ''}
                  onChange={(e) => setFormData({ ...formData, expiresAfterDays: e.target.value ? Number(e.target.value) : null })}
                  placeholder="30"
                  className="bg-surface-muted border-border"
                />
              </div>
              <div className="space-y-2">
                <Label>القيمة (اختياري)</Label>
                <Input
                  type="number"
                  aria-label="القيمة (اختياري)" value={formData.value ?? ''}
                  onChange={(e) => setFormData({ ...formData, value: e.target.value ? Number(e.target.value) : null })}
                  placeholder="20"
                  className="bg-surface-muted border-border"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>المخزون</Label>
                <Input
                  type="number"
                  aria-label="المخزون" value={formData.stockQuantity ?? ''}
                  onChange={(e) => setFormData({ ...formData, stockQuantity: e.target.value ? Number(e.target.value) : null })}
                  placeholder="50"
                  className="bg-surface-muted border-border"
                />
              </div>
              <div className="space-y-2">
                <Label>رابط الصورة (اختياري)</Label>
                <Input
                  aria-label="رابط الصورة (اختياري)" value={formData.imageUrl}
                  onChange={(e) => setFormData({ ...formData, imageUrl: e.target.value })}
                  placeholder="https://..."
                  className="bg-surface-muted border-border"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>نص الشارة (اختياري)</Label>
              <Input
                aria-label="نص الشارة (اختياري)" value={formData.badgeText}
                onChange={(e) => setFormData({ ...formData, badgeText: e.target.value })}
                placeholder="الأكثر شعبية"
                className="bg-surface-muted border-border"
              />
            </div>

            <div className="flex items-center justify-between p-4 rounded-lg bg-surface-muted border border-border">
              <div>
                <Label>مخزون غير محدود</Label>
                <p className="text-xs text-muted-foreground">لا يوجد حد للمخزون</p>
              </div>
              <Switch
                disabled={blocked}
                checked={formData.unlimitedStock}
                onCheckedChange={(v) => setFormData({ ...formData, unlimitedStock: v })}
              />
            </div>

            <div className="flex items-center justify-between p-4 rounded-lg bg-surface-muted border border-border">
              <div>
                <Label>مميز</Label>
                <p className="text-xs text-muted-foreground">عرض في القائمة المميزة</p>
              </div>
              <Switch
                disabled={blocked}
                checked={formData.isFeatured}
                onCheckedChange={(v) => setFormData({ ...formData, isFeatured: v })}
              />
            </div>

            <div className="flex items-center justify-between p-4 rounded-lg bg-surface-muted border border-border">
              <div>
                <Label>نشط</Label>
                <p className="text-xs text-muted-foreground">متاح للشراء</p>
              </div>
              <Switch
                disabled={blocked}
                checked={formData.isActive}
                onCheckedChange={(v) => setFormData({ ...formData, isActive: v })}
              />
            </div>

          </fieldset>
            {!itemValid && <p className="text-sm text-muted-foreground">أكمل الكود والاسمين والتصنيف والقيم الرقمية الصالحة قبل الحفظ.</p>}
            <div className="flex flex-wrap gap-3 pt-4">
              <Button
                onClick={handleSave}
                disabled={blocked || !itemValid}
                className="flex-1 bg-primary hover:bg-primary-hover text-primary-foreground font-semibold"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : null}
                {editingItem ? 'حفظ التغييرات' : 'إضافة المنتج'}
              </Button>
              <Button
                variant="outline"
                className="flex-1 border-border hover:bg-surface-muted"
                disabled={actionBusy}
                onClick={() => { if (!lock.current) setModalOpen(false); }}
              >
                إلغاء
              </Button>
            </div>
        </DialogContent>
      </Dialog>

      <Dialog open={catModalOpen} onOpenChange={open => { if (!lock.current) setCatModalOpen(open); }}>
        <DialogContent showCloseButton={!actionBusy} className="bg-card border-border text-foreground sm:max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              {editingCategory ? 'تعديل التصنيف' : 'تصنيف جديد'}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              إدارة تصنيفات متجر CUT CLUB
            </DialogDescription>
          </DialogHeader>

          {catError && (
            <div role="alert" className="p-3 rounded-lg bg-destructive-soft border border-destructive/30 text-destructive text-sm">
              {catError}
            </div>
          )}

          <fieldset disabled={actionBusy || !ready} className="min-w-0 space-y-4 py-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>الكود</Label>
                <Input aria-label="الكود" value={catForm.code} onChange={(e) => setCatForm({ ...catForm, code: e.target.value })} placeholder="CAT-001" className="bg-surface-muted border-border" />
              </div>
              <div className="space-y-2">
                <Label>الترتيب</Label>
                <Input type="number" aria-label="الترتيب" value={Number.isNaN(catForm.sortOrder) ? "" : catForm.sortOrder} onChange={(e) => setCatForm({ ...catForm, sortOrder: e.target.value === "" ? Number.NaN : Number(e.target.value) })} className="bg-surface-muted border-border" />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>الاسم بالعربية</Label>
                <Input aria-label="الاسم بالعربية" value={catForm.nameAr} onChange={(e) => setCatForm({ ...catForm, nameAr: e.target.value })} placeholder="الاسم العربي" className="bg-surface-muted border-border" />
              </div>
              <div className="space-y-2">
                <Label>الاسم بالإنجليزية</Label>
                <Input aria-label="الاسم بالإنجليزية" value={catForm.nameEn} onChange={(e) => setCatForm({ ...catForm, nameEn: e.target.value })} placeholder="English name" className="bg-surface-muted border-border" />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>الوصف بالعربية</Label>
                <Input aria-label="الوصف بالعربية" value={catForm.descriptionAr} onChange={(e) => setCatForm({ ...catForm, descriptionAr: e.target.value })} placeholder="..." className="bg-surface-muted border-border" />
              </div>
              <div className="space-y-2">
                <Label>الوصف بالإنجليزية</Label>
                <Input aria-label="الوصف بالإنجليزية" value={catForm.descriptionEn} onChange={(e) => setCatForm({ ...catForm, descriptionEn: e.target.value })} placeholder="..." className="bg-surface-muted border-border" />
              </div>
            </div>
            <div className="space-y-2">
              <Label>الأيقونة (اسم الأيقونة)</Label>
              <Input aria-label="الأيقونة" value={catForm.icon} onChange={(e) => setCatForm({ ...catForm, icon: e.target.value })} placeholder="Gift" className="bg-surface-muted border-border" />
            </div>
            <div className="flex items-center justify-between p-4 rounded-lg bg-surface-muted border border-border">
              <div>
                <Label>نشط</Label>
                <p className="text-xs text-muted-foreground">متاح في المتجر</p>
              </div>
              <Switch disabled={blocked} checked={catForm.isActive} onCheckedChange={(v) => setCatForm({ ...catForm, isActive: v })} />
            </div>

          </fieldset>
            {!categoryValid && <p className="text-sm text-muted-foreground">أكمل الكود والاسمين والترتيب الصالح قبل الحفظ.</p>}
            <div className="flex flex-wrap gap-3 pt-2">
              <Button onClick={handleSaveCategory} disabled={blocked || !categoryValid} className="flex-1 bg-primary hover:bg-primary-hover text-primary-foreground font-semibold">
                {catSaving ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : null}
                {editingCategory ? 'حفظ التغييرات' : 'إنشاء التصنيف'}
              </Button>
              <Button variant="outline" className="flex-1 border-border hover:bg-surface-muted" disabled={actionBusy} onClick={() => { if (!lock.current) setCatModalOpen(false); }}>
                إلغاء
              </Button>
            </div>

          {categories.length > 0 && (
            <div className="border-t border-border pt-4 mt-2">
              <h3 className="text-sm font-bold text-muted-foreground mb-3">التصنيفات الحالية</h3>
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {categories.map((cat) => (
                  <div key={cat.categoryId} className="flex items-center justify-between p-3 rounded-lg bg-surface-muted border border-border">
                    <div>
                      <p className="text-sm font-medium text-foreground">{cat.nameAr}</p>
                      <p className="text-xs text-muted-foreground">{cat.code} · {cat.isActive ? 'نشط' : 'غير نشط'}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="sm" disabled={blocked} aria-label={"تعديل التصنيف " + cat.nameAr} onClick={() => openEditCategory(cat)} className="text-warning hover:bg-warning-soft h-11 w-11 p-0">
                        <Edit className="w-4 h-4" />
                      </Button>
                      <Button variant="ghost" size="sm" disabled={blocked || !cat.isActive} aria-label={"إلغاء تنشيط التصنيف " + cat.nameAr} onClick={() => handleDeleteCategory(cat)} className="text-destructive hover:bg-destructive-soft h-11 w-11 p-0">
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
