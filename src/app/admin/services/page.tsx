'use client';

import { canonicalCatalogKind, type CatalogItemKind } from '@/lib/catalog/catalogItemKind';

import { useState, useEffect, useCallback, useRef, type ReactNode } from 'react';
import {
  Scissors, Plus, Edit2, Trash2, Loader2, FolderOpen,
  FolderPlus, Settings, Search, Clock, MoreVertical, Users,
  ImageIcon, X, ChevronUp, ChevronDown, RotateCcw, CheckCircle2, AlertTriangle,
  Eye, EyeOff, ListOrdered,
} from 'lucide-react';
import { SERVICE_IMAGE_PRESETS } from '@/lib/serviceImages';
import {
  evaluateServiceEligibility,
  isRetailProductClassification,
} from '@/lib/booking/publicBookingServicePolicy';
import PageHeader from '@/components/shared/PageHeader';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import KpiCard from '@/components/shared/KpiCard';
import { AdminTableSkeleton } from '@/components/shared/AdminPageSkeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { CategoryBadge } from '@/components/shared/CategoryBadge';
import { getCategoryTheme } from '@/lib/categoryTheme';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';

/** Labelled field inside a mobile card (the desktop table keeps its columns). */
function MobileField({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 min-w-0 break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

function isServiceSoftDeleted(service: { isDeleted?: boolean | number | null }): boolean {
  return Number(service.isDeleted) === 1 || service.isDeleted === true;
}

function serviceDataQuality(service: Service) {
  const eligibility = evaluateServiceEligibility({
    ProID: service.ProID,
    ProName: service.ProName,
    ProNameAr: service.ProNameAr,
    SPrice1: service.SPrice1,
    DurationMinutes: service.DurationMinutes,
    isDeleted: service.isDeleted,
    ProType: service.ProType,
    CatID: service.CatID,
    CatName: service.CatName,
    CatType: service.CatType,
  });
  const missingDuration =
    service.DurationMinutes == null ||
    !Number.isFinite(Number(service.DurationMinutes)) ||
    Number(service.DurationMinutes) <= 0;
  const invalidPrice =
    service.SPrice1 == null ||
    !Number.isFinite(Number(service.SPrice1)) ||
    Number(service.SPrice1) < 0 ||
    Number(service.SPrice1) === 0;
  const isProduct = isRetailProductClassification({
    ProType: service.ProType,
    CatType: service.CatType,
    CatName: service.CatName,
  });
  return {
    eligibility,
    missingDuration,
    invalidPrice,
    isProduct,
    publicBookable: eligibility.eligible,
  };
}

interface Service {
  ProID: number;
  ProName: string;
  ProNameAr: string | null;
  SPrice1: number;
  Bonus: number;
  CatID: number | null;
  CatName: string | null;
  CatType?: string | null;
  ProType?: string | null;
  SalesCount: number;
  isDeleted?: boolean;
  DurationMinutes: number | null;
  ImageUrl: string | null;
  ProSortOrder?: number;
}

interface BarberDurationItem {
  empId: number;
  empName: string;
  overrideDurationMinutes: number | null;
  effectiveDurationMinutes: number;
  durationSource: string;
  pendingValue: string;
}

interface Category {
  CatID: number;
  CatName: string;
  ServiceCount: number;
  SortOrder: number;
  IsActive?: boolean;
}

interface ServiceFormData {
  ProType: CatalogItemKind | '';
  ProName: string;
  ProNameAr: string;
  SPrice1: number;
  Bonus: number;
  CatID: number | null;
  isActive: boolean;
  ImageUrl: string;
}

interface ExecutionStepDraft {
  key: string;
  TitleAr: string;
  TitleEn: string;
  DetailAr: string;
  DetailEn: string;
  DurationMinutes: string;
}

function emptyExecutionStep(): ExecutionStepDraft {
  return {
    key: `step-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    TitleAr: '',
    TitleEn: '',
    DetailAr: '',
    DetailEn: '',
    DurationMinutes: '',
  };
}

interface CategoryFormData {
  CatName: string;
  Description?: string;
  isActive: boolean;
}

export default function ServicesManagementPage() {
  // State
  const [services, setServices] = useState<Service[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [isClient, setIsClient] = useState(false);

  useEffect(() => {
    setIsClient(true);
  }, []);

  // Service Modal State
  const [serviceModalOpen, setServiceModalOpen] = useState(false);
  const [editingService, setEditingService] = useState<Service | null>(null);
  const [serviceSaving, setServiceSaving] = useState(false);
  const [uploadingServiceImage, setUploadingServiceImage] = useState(false);
  const [serviceImageUploadError, setServiceImageUploadError] = useState('');
  const [serviceFormData, setServiceFormData] = useState<ServiceFormData>({
    ProType: '',
    ProName: '',
    ProNameAr: '',
    SPrice1: 0,
    Bonus: 0,
    CatID: null,
    isActive: true,
    ImageUrl: '',
  });
  const [executionSteps, setExecutionSteps] = useState<ExecutionStepDraft[]>([]);
  const [stepsLoading, setStepsLoading] = useState(false);
  const [stepsPreviewOpen, setStepsPreviewOpen] = useState(false);

  // Duration state per service (inline edit)
  const [durationEdits, setDurationEdits] = useState<Record<number, string>>({});
  const [durationSaving, setDurationSaving] = useState<Record<number, boolean>>({});

  // Barber-duration modal
  const [barberDurModal, setBarberDurModal] = useState(false);
  const [barberDurService, setBarberDurService] = useState<Service | null>(null);
  const [barberDurItems, setBarberDurItems] = useState<BarberDurationItem[]>([]);
  const [barberDurLoading, setBarberDurLoading] = useState(false);
  const [barberDurSaving, setBarberDurSaving] = useState(false);

  // Restore soft-deleted service
  const [restoreTarget, setRestoreTarget] = useState<Service | null>(null);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoreSaving, setRestoreSaving] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description?: string;
    confirmLabel?: string;
    destructive?: boolean;
    reasonLabel?: string;
    onCancel?: () => void;
    run: (reason: string) => void | Promise<void>;
  } | null>(null);
  const [confirmingAction, setConfirmingAction] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; type: 'success' | 'error'; message: string }[]>([]);
  const toastIdRef = useRef(0);

  const addToast = useCallback((type: 'success' | 'error', message: string) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
  }, []);

  const openBarberDurModal = async (service: Service) => {
    setBarberDurService(service);
    setBarberDurModal(true);
    setBarberDurLoading(true);
    try {
      const res = await fetch(`/api/services/${service.ProID}/barber-durations`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل التحميل');
      setBarberDurItems(
        (data.barbers as BarberDurationItem[]).map(b => ({
          ...b,
          pendingValue: b.overrideDurationMinutes !== null ? String(b.overrideDurationMinutes) : '',
        }))
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBarberDurLoading(false);
    }
  };

  const saveBarberDurations = async () => {
    if (!barberDurService) return;
    setBarberDurSaving(true);
    try {
      const items = barberDurItems.map(b => ({
        empId: b.empId,
        durationMinutes: b.pendingValue.trim() === '' ? null : parseInt(b.pendingValue),
      }));
      const res = await fetch(`/api/services/${barberDurService.ProID}/barber-durations`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل الحفظ');
      setBarberDurModal(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBarberDurSaving(false);
    }
  };

  const saveDurationMinutes = async (service: Service) => {
    const raw = durationEdits[service.ProID];
    const val = raw === '' ? null : parseInt(raw);
    if (val !== null && (isNaN(val) || val < 5 || val > 240)) {
      setError('مدة الخدمة يجب أن تكون بين 5 و 240 دقيقة');
      return;
    }
    setDurationSaving(prev => ({ ...prev, [service.ProID]: true }));
    try {
      const res = await fetch(`/api/services/${service.ProID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ durationMinutes: val }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل الحفظ');
      await loadData();
      setDurationEdits(prev => { const n = { ...prev }; delete n[service.ProID]; return n; });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setDurationSaving(prev => ({ ...prev, [service.ProID]: false }));
    }
  };

  // Category Modal State
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [categorySaving, setCategorySaving] = useState(false);
  const [reorderSaving, setReorderSaving] = useState(false);
  /** Draft position inputs (1-based display rank) keyed by CatID */
  const [positionDrafts, setPositionDrafts] = useState<Record<number, string>>({});
  const [categoryFormData, setCategoryFormData] = useState<CategoryFormData>({
    CatName: '',
    Description: '',
    isActive: true,
  });

  // Load data
  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [servicesRes, categoriesRes] = await Promise.all([
        fetch('/api/services'),
        fetch('/api/services/categories'),
      ]);

      const servicesData = await servicesRes.json();
      const categoriesData = await categoriesRes.json();

      if (!servicesRes.ok) throw new Error(servicesData.error || 'خطأ في تحميل الخدمات');
      if (!categoriesRes.ok) throw new Error(categoriesData.error || 'خطأ في تحميل الفئات');

      setServices(Array.isArray(servicesData) ? servicesData : []);
      setCategories(Array.isArray(categoriesData) ? categoriesData : []);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Filter services — hide soft-deleted unless showDeleted is on
  const filteredServices = services.filter(service => {
    if (!showDeleted && isServiceSoftDeleted(service)) return false;
    const matchesSearch = service.ProName.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesCategory = !selectedCategory || selectedCategory === 'all' || service.CatID?.toString() === selectedCategory;
    return matchesSearch && matchesCategory;
  });

  const deletedCount = services.filter(isServiceSoftDeleted).length;

  // Service CRUD operations
  const loadExecutionSteps = useCallback(async (proId: number) => {
    setStepsLoading(true);
    try {
      const res = await fetch(`/api/services/${proId}/steps`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل تحميل خطوات التنفيذ');
      const rows = Array.isArray(data.steps) ? data.steps : [];
      setExecutionSteps(
        rows.map((s: {
          TitleAr?: string | null;
          TitleEn?: string | null;
          DetailAr?: string | null;
          DetailEn?: string | null;
          DurationMinutes?: number | null;
        }, i: number) => ({
          key: `loaded-${proId}-${i}`,
          TitleAr: s.TitleAr ?? '',
          TitleEn: s.TitleEn ?? '',
          DetailAr: s.DetailAr ?? '',
          DetailEn: s.DetailEn ?? '',
          DurationMinutes:
            s.DurationMinutes != null && Number.isFinite(Number(s.DurationMinutes))
              ? String(s.DurationMinutes)
              : '',
        })),
      );
    } catch (e: unknown) {
      setExecutionSteps([]);
      setError(e instanceof Error ? e.message : 'فشل تحميل خطوات التنفيذ');
    } finally {
      setStepsLoading(false);
    }
  }, []);

  const openServiceModal = (service?: Service) => {
    setServiceImageUploadError('');
    setStepsPreviewOpen(false);
    if (service) {
      setEditingService(service);
      setServiceFormData({
        ProType: canonicalCatalogKind(service.ProType) ?? canonicalCatalogKind(service.CatType) ?? '',
        ProName: service.ProName,
        ProNameAr: service.ProNameAr || '',
        SPrice1: service.SPrice1,
        Bonus: service.Bonus,
        CatID: service.CatID,
        isActive: !isServiceSoftDeleted(service),
        ImageUrl: service.ImageUrl || '',
      });
      if (service.DurationMinutes !== null && service.DurationMinutes !== undefined) {
        setDurationEdits(prev => ({ ...prev, [service.ProID]: String(service.DurationMinutes) }));
      }
      setExecutionSteps([]);
      setServiceModalOpen(true);
      void loadExecutionSteps(service.ProID);
    } else {
      setEditingService(null);
      setServiceFormData({
        ProType: '',
        ProName: '',
        ProNameAr: '',
        SPrice1: 0,
        Bonus: 0,
        CatID: null,
        isActive: true,
        ImageUrl: '',
      });
      setExecutionSteps([]);
      setStepsLoading(false);
      setServiceModalOpen(true);
    }
  };

  const updateExecutionStep = (key: string, patch: Partial<ExecutionStepDraft>) => {
    setExecutionSteps((prev) =>
      prev.map((s) => (s.key === key ? { ...s, ...patch } : s)),
    );
  };

  const moveExecutionStep = (index: number, direction: -1 | 1) => {
    setExecutionSteps((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return next;
    });
  };

  const removeExecutionStep = (key: string) => {
    setExecutionSteps((prev) => prev.filter((s) => s.key !== key));
  };

  const handleServiceImageUpload = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setServiceImageUploadError('');
      setUploadingServiceImage(true);
      try {
        const body = new FormData();
        body.append('file', file);
        if (editingService?.ProID) body.append('serviceId', String(editingService.ProID));
        const res = await fetch('/api/admin/services/upload-image', {
          method: 'POST',
          body,
        });
        const data = await res.json();
        if (!res.ok || !data.ok || !data.imageUrl) {
          throw new Error(data.error || 'فشل رفع الصورة');
        }
        setServiceFormData((prev) => ({ ...prev, ImageUrl: String(data.imageUrl) }));
      } catch (e: unknown) {
        setServiceImageUploadError(e instanceof Error ? e.message : 'فشل رفع الصورة');
      } finally {
        setUploadingServiceImage(false);
      }
    },
    [editingService?.ProID],
  );

  const saveService = async () => {
    if (!serviceFormData.ProName.trim()) {
      setError('يجب إدخال اسم الخدمة');
      return;
    }

    if (!serviceFormData.ProType) { setError('اختر نوع الصنف: خدمة أو منتج'); return; }
    setServiceSaving(true);
    try {
      const url = editingService 
        ? `/api/services/${editingService.ProID}`
        : '/api/services';
      
      const method = editingService ? 'PUT' : 'POST';
      
      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(serviceFormData),
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'فشل حفظ الخدمة');
      }

      const proId = editingService?.ProID ?? Number(data.ProID);
      if (!Number.isFinite(proId) || proId <= 0) {
        throw new Error('تعذر تحديد معرف الخدمة بعد الحفظ');
      }

      const stepsPayload = executionSteps.map((s, i) => ({
        TitleAr: s.TitleAr.trim() || null,
        TitleEn: s.TitleEn.trim() || null,
        DetailAr: s.DetailAr.trim() || null,
        DetailEn: s.DetailEn.trim() || null,
        DurationMinutes: s.DurationMinutes.trim() === ''
          ? null
          : parseInt(s.DurationMinutes, 10),
        SortOrder: (i + 1) * 10,
      }));

      const stepsRes = await fetch(`/api/services/${proId}/steps`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ steps: stepsPayload }),
      });
      const stepsData = await stepsRes.json();
      if (!stepsRes.ok) {
        throw new Error(stepsData.error || 'تم حفظ الخدمة لكن فشل حفظ خطوات التنفيذ');
      }

      await loadData();
      setServiceModalOpen(false);
      addToast('success', editingService ? 'تم تحديث الخدمة وخطواتها' : 'تم إضافة الخدمة وخطواتها');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setServiceSaving(false);
    }
  };

  const deleteService = (serviceId: number) => {
    setPendingConfirm({
      title: 'هل أنت متأكد من حذف هذه الخدمة؟',
      confirmLabel: 'حذف',
      destructive: true,
      run: async () => {
    try {
      const response = await fetch(`/api/services/${serviceId}`, {
        method: 'DELETE',
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'فشل حذف الخدمة');
      }

      await loadData();
      addToast('success', 'تم حذف الخدمة');
    } catch (e: any) {
      setError(e.message);
      addToast('error', e.message || 'فشل حذف الخدمة');
    }
      },
    });
  };

  const openRestoreConfirm = (service: Service) => {
    setRestoreTarget(service);
    setRestoreConfirmOpen(true);
  };

  const confirmRestoreService = async () => {
    if (!restoreTarget || restoreSaving) return;
    setRestoreSaving(true);
    try {
      const response = await fetch(`/api/services/${restoreTarget.ProID}/restore`, {
        method: 'PATCH',
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'فشل استعادة الخدمة');
      }
      setRestoreConfirmOpen(false);
      setRestoreTarget(null);
      await loadData();
      addToast(
        'success',
        data.alreadyActive
          ? 'الخدمة كانت نشطة بالفعل'
          : `تم استعادة «${restoreTarget.ProName}» بنجاح`,
      );
    } catch (e: any) {
      addToast('error', e.message || 'فشل استعادة الخدمة');
    } finally {
      setRestoreSaving(false);
    }
  };

  // Category CRUD operations
  const openCategoryModal = (category?: Category) => {
    if (category) {
      setEditingCategory(category);
      setCategoryFormData({
        CatName: category.CatName,
        Description: '',
        isActive: true,
      });
    } else {
      setEditingCategory(null);
      setCategoryFormData({
        CatName: '',
        Description: '',
        isActive: true,
      });
    }
    setCategoryModalOpen(true);
  };

  const saveCategory = async () => {
    if (!categoryFormData.CatName.trim()) {
      setError('يجب إدخال اسم الفئة');
      return;
    }

    setCategorySaving(true);
    try {
      const url = editingCategory 
        ? `/api/services/categories/${editingCategory.CatID}`
        : '/api/services/categories';
      
      const method = editingCategory ? 'PUT' : 'POST';
      
      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(categoryFormData),
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'فشل حفظ الفئة');
      }

      await loadData();
      setCategoryModalOpen(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCategorySaving(false);
    }
  };

  const deleteCategory = (categoryId: number) => {
    setPendingConfirm({
      title: 'هل أنت متأكد من حذف هذه الفئة؟',
      description: 'التصنيف لازم يكون فاضي، ومش هيتم تعديل أو حذف أي خدمة أو موظف مربوط بيه.',
      confirmLabel: 'حذف',
      destructive: true,
      run: async () => {
    try {
      const response = await fetch(`/api/services/categories/${categoryId}`, {
        method: 'DELETE',
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'فشل حذف الفئة');
      }

      await loadData();
    } catch (e: any) {
      setError(e.message);
    }
      },
    });
  };

  /** Switch a category off/on. Off = hidden from the public catalogue and booking,
   *  nothing is deleted — this is the safe alternative to deleting a category. */
  const toggleCategoryActive = async (category: Category) => {
    const nextActive = category.IsActive === false;
    setCategorySaving(true);
    try {
      const response = await fetch(`/api/services/categories/${category.CatID}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ IsActive: nextActive }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'فشل تغيير حالة الفئة');
      setCategories((prev) =>
        prev.map((c) => (c.CatID === category.CatID ? { ...c, IsActive: nextActive } : c)),
      );
    } catch (e: any) {
      setError(e.message);
      await loadData();
    } finally {
      setCategorySaving(false);
    }
  };

  /** Persist full category display order (first id = shown first). */
  const persistCategoryOrder = async (ordered: Category[]) => {
    const optimistic = ordered.map((c, i) => ({ ...c, SortOrder: (i + 1) * 10 }));
    setCategories(optimistic);
    setPositionDrafts({});
    setReorderSaving(true);
    try {
      const res = await fetch('/api/services/categories/reorder', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoryIds: ordered.map((c) => c.CatID) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل حفظ الترتيب');
      if (Array.isArray(data.categories)) {
        setCategories(data.categories);
      }
    } catch (e: any) {
      setError(e.message);
      await loadData();
    } finally {
      setReorderSaving(false);
    }
  };

  /** Move a service up/down inside its own category and persist the order. */
  const moveService = async (service: Service, direction: 'up' | 'down') => {
    if (!service.CatID) return;
    const inCategory = services
      .filter((s) => s.CatID === service.CatID && !isServiceSoftDeleted(s))
      .sort(
        (a, b) =>
          (a.ProSortOrder ?? 0) - (b.ProSortOrder ?? 0) || a.ProID - b.ProID,
      );
    const index = inCategory.findIndex((s) => s.ProID === service.ProID);
    const swapWith = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || swapWith < 0 || swapWith >= inCategory.length) return;

    const next = [...inCategory];
    [next[index], next[swapWith]] = [next[swapWith], next[index]];

    try {
      const res = await fetch('/api/services/reorder', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          categoryId: service.CatID,
          serviceIds: next.map((s) => s.ProID),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل حفظ ترتيب الخدمات');
      await loadData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const sortedCategories = [...categories].sort(
    (a, b) => (a.SortOrder ?? 0) - (b.SortOrder ?? 0) || a.CatName.localeCompare(b.CatName, 'ar'),
  );

  /** Move category up/down in display order and persist via reorder API. */
  const moveCategory = async (categoryId: number, direction: 'up' | 'down') => {
    const sorted = sortedCategories;
    const index = sorted.findIndex((c) => c.CatID === categoryId);
    if (index < 0) return;
    const swapWith = direction === 'up' ? index - 1 : index + 1;
    if (swapWith < 0 || swapWith >= sorted.length) return;

    const next = [...sorted];
    [next[index], next[swapWith]] = [next[swapWith], next[index]];
    await persistCategoryOrder(next);
  };

  /**
   * Set absolute 1-based display position (1 = first).
   * Clamps to 1..N and moves the category into that slot.
   */
  const setCategoryPosition = async (categoryId: number, rawPosition: string) => {
    const sorted = sortedCategories;
    const fromIndex = sorted.findIndex((c) => c.CatID === categoryId);
    if (fromIndex < 0) return;

    const parsed = parseInt(rawPosition.trim(), 10);
    if (isNaN(parsed)) {
      setPositionDrafts((prev) => {
        const next = { ...prev };
        delete next[categoryId];
        return next;
      });
      return;
    }

    const toIndex = Math.max(0, Math.min(sorted.length - 1, parsed - 1));
    if (toIndex === fromIndex) {
      setPositionDrafts((prev) => {
        const next = { ...prev };
        delete next[categoryId];
        return next;
      });
      return;
    }

    const next = [...sorted];
    const [item] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, item);
    await persistCategoryOrder(next);
  };

  // Statistics
  const totalServices = services.length;
  const activeServices = services.filter(s => !isServiceSoftDeleted(s)).length;
  const totalCategories = categories.length;
  const avgPrice = services.length > 0 
    ? services.reduce((sum, s) => sum + s.SPrice1, 0) / services.length 
    : 0;

  return (
    <div className="min-w-0 p-3 sm:p-6 max-w-7xl mx-auto space-y-6" dir="rtl">
      <ConfirmDialog
        open={!!pendingConfirm}
        title={pendingConfirm?.title ?? ''}
        description={pendingConfirm?.description}
        confirmLabel={pendingConfirm?.confirmLabel}
        destructive={pendingConfirm?.destructive}
        reasonLabel={pendingConfirm?.reasonLabel}
        confirming={confirmingAction}
        onCancel={() => { pendingConfirm?.onCancel?.(); setPendingConfirm(null); }}
        onConfirm={(reason) => {
          if (!pendingConfirm || confirmingAction) return;
          const action = pendingConfirm;
          setConfirmingAction(true);
          void (async () => {
            try { await action.run(reason); }
            finally {
              setConfirmingAction(false);
              setPendingConfirm((cur) => (cur === action ? null : cur));
            }
          })();
        }}
      />
      {/* Barber Duration Modal */}
      <Dialog open={barberDurModal} onOpenChange={setBarberDurModal}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl flex items-center gap-2">
              <Users className="w-5 h-5 text-warning" />
              مدة الخدمة حسب الصنايعي — {barberDurService?.ProName}
            </DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground -mt-2">
            مدة الصنايعي تؤثر على المواعيد المتاحة في الحجز الإلكتروني. اترك الحقل فارغًا لاستخدام مدة الخدمة الافتراضية.
          </p>
          {barberDurLoading ? (
            <div className="py-10 text-center text-muted-foreground">
              <Loader2 className="w-6 h-6 mx-auto animate-spin mb-2" />
              <p className="text-sm">جاري التحميل...</p>
            </div>
          ) : (
            <div className="max-h-96 overflow-y-auto">
              {/* Mobile cards (<md): same inputs/state as the table below. */}
              <div className="space-y-3 md:hidden">
                {barberDurItems.map((b, i) => {
                  const pendingNum = b.pendingValue === '' ? null : parseInt(b.pendingValue);
                  const effective = pendingNum !== null && !isNaN(pendingNum)
                    ? pendingNum
                    : b.effectiveDurationMinutes;
                  const src = pendingNum !== null && !isNaN(pendingNum) ? 'مخصصة' :
                    b.durationSource === 'EMP_SERVICE_OVERRIDE' ? 'مخصصة' :
                    b.durationSource === 'SERVICE_DEFAULT' ? 'الافتراضية' : 'النظام';
                  return (
                    <div key={b.empId} className="space-y-2 rounded-xl border border-border bg-card p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 break-words font-medium text-foreground">{b.empName}</span>
                        <Badge
                          variant={src === 'مخصصة' ? 'default' : 'secondary'}
                          className={`shrink-0 text-xs ${src === 'مخصصة' ? 'bg-warning-soft text-warning border-warning/30' : 'bg-muted text-muted-foreground'}`}
                        >
                          {src}
                        </Badge>
                      </div>
                      <label htmlFor={`barber-duration-${b.empId}`} className="block text-[11px] text-muted-foreground">
                        مدة مخصصة (دقيقة)
                      </label>
                      <div className="flex items-center gap-2">
                        <Input
                          id={`barber-duration-${b.empId}`}
                          type="number"
                          inputMode="numeric"
                          dir="ltr"
                          min={5} max={240}
                          placeholder="—"
                          value={b.pendingValue}
                          onChange={e => {
                            const updated = [...barberDurItems];
                            updated[i] = { ...updated[i], pendingValue: e.target.value };
                            setBarberDurItems(updated);
                          }}
                          className="min-h-11 min-w-0 flex-1 bg-muted border-border text-center text-base text-foreground"
                        />
                        <span className="shrink-0 text-xs text-muted-foreground">دقيقة</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        المدة الفعلية: <bdi className="text-sm text-foreground">{effective} دقيقة</bdi>
                      </p>
                    </div>
                  );
                })}
              </div>
              <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow className="border-border">
                    <TableHead className="text-right text-muted-foreground">الصنايعي</TableHead>
                    <TableHead className="text-right text-muted-foreground">مدة مخصصة</TableHead>
                    <TableHead className="text-right text-muted-foreground">المدة الفعلية</TableHead>
                    <TableHead className="text-right text-muted-foreground">المصدر</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {barberDurItems.map((b, i) => {
                    const pendingNum = b.pendingValue === '' ? null : parseInt(b.pendingValue);
                    const effective = pendingNum !== null && !isNaN(pendingNum)
                      ? pendingNum
                      : b.effectiveDurationMinutes;
                    const src = pendingNum !== null && !isNaN(pendingNum) ? 'مخصصة' :
                      b.durationSource === 'EMP_SERVICE_OVERRIDE' ? 'مخصصة' :
                      b.durationSource === 'SERVICE_DEFAULT' ? 'الافتراضية' : 'النظام';
                    return (
                      <TableRow key={b.empId} className="border-border">
                        <TableCell className="text-foreground font-medium">{b.empName}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Input
                              type="number" inputMode="decimal"
                              min={5} max={240}
                              placeholder="—"
                              value={b.pendingValue}
                              onChange={e => {
                                const updated = [...barberDurItems];
                                updated[i] = { ...updated[i], pendingValue: e.target.value };
                                setBarberDurItems(updated);
                              }}
                              className="w-20 bg-muted border-border text-foreground text-center h-8"
                            />
                            <span className="text-xs text-muted-foreground">دقيقة</span>
                          </div>
                        </TableCell>
                        <TableCell className="text-foreground text-sm">{effective} دقيقة</TableCell>
                        <TableCell>
                          <Badge
                            variant={src === 'مخصصة' ? 'default' : 'secondary'}
                            className={`text-xs ${src === 'مخصصة' ? 'bg-warning-soft text-warning border-warning/30' : 'bg-muted text-muted-foreground'}`}
                          >
                            {src}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              </div>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            مدة الخدمة الافتراضية تُستخدم إذا لم يتم تحديد مدة خاصة للصنايعي.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setBarberDurModal(false)} className="border-border hover:bg-surface-muted">إلغاء</Button>
            <Button onClick={saveBarberDurations} disabled={barberDurSaving} className="bg-primary hover:bg-primary/85 text-primary-foreground">
              {barberDurSaving ? <><Loader2 className="w-4 h-4 ml-2 animate-spin" />جاري الحفظ...</> : 'حفظ مدد الصنايعية'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <PageHeader
        title="إدارة الخدمات والفئات"
        description="إدارة خدمات الصالون وتصنيفاتها — إضافة وتعديل وحذف الخدمات والفئات"
      >
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="gap-2 border-border hover:bg-surface-muted"
            onClick={() => openCategoryModal()}
          >
            <FolderPlus className="w-4 h-4" />
            فئة جديدة
          </Button>
          <Button
            className="gap-2 bg-primary hover:bg-primary/85 text-primary-foreground"
            onClick={() => openServiceModal()}
          >
            <Plus className="w-4 h-4" />
            خدمة جديدة
          </Button>
        </div>
      </PageHeader>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <KpiCard title="إجمالي الخدمات" value={totalServices} icon={<Scissors className="w-5 h-5" />} variant="default" />
        <KpiCard title="خدمات نشطة" value={activeServices} icon={<Scissors className="w-5 h-5" />} variant="primary" />
        <KpiCard title="إجمالي الفئات" value={totalCategories} icon={<FolderOpen className="w-5 h-5" />} variant="success" />
        <KpiCard title="متوسط السعر" value={`${avgPrice.toFixed(0)} جنيه`} icon={<Settings className="w-5 h-5" />} variant="warning" />
      </div>

      {/* Error Display */}
      {error && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-destructive/30 bg-destructive-soft">
          <span className="text-sm text-destructive">{error}</span>
          <button onClick={() => setError('')} aria-label="إغلاق" className="grid min-h-11 min-w-11 shrink-0 place-items-center text-destructive hover:text-destructive md:min-h-0 md:min-w-0">
            ×
          </button>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-4 items-center">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute right-3 top-1/2 transform -translate-y-1/2 text-muted-foreground w-4 h-4" />
          <Input
            placeholder="البحث عن خدمة..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="min-h-11 pr-10 bg-muted border-border text-base text-foreground placeholder:text-muted-foreground md:min-h-0 md:text-sm"
          />
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <label className="text-sm text-muted-foreground">الفئة:</label>
          {isClient ? (
            <Select value={selectedCategory} onValueChange={setSelectedCategory}>
              <SelectTrigger className="min-h-11 w-48 bg-muted border-border text-foreground md:min-h-0">
                <SelectValue placeholder="جميع الفئات" />
              </SelectTrigger>
              <SelectContent className="bg-muted border-border">
                <SelectItem value="all" className="text-foreground">جميع الفئات</SelectItem>
                {categories.map(cat => (
                  <SelectItem key={cat.CatID} value={cat.CatID.toString()} className="text-foreground">
                    {cat.CatName} ({cat.ServiceCount})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="w-48 h-10 bg-muted border-border text-foreground flex items-center px-3 rounded">
              جميع الفئات
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setShowDeleted((v) => !v)}
            className={`min-h-11 gap-1.5 border-border md:min-h-0 ${
              showDeleted
                ? 'bg-muted text-foreground border-border'
                : 'bg-muted text-muted-foreground hover:text-foreground'
            }`}
          >
            {showDeleted ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {showDeleted
              ? 'إخفاء المحذوف'
              : deletedCount > 0
                ? `إظهار المحذوف (${deletedCount})`
                : 'إظهار المحذوف'}
          </Button>
        </div>
      </div>

      {/* Services Table */}
      <div className="rounded-xl border border-border overflow-hidden">
        <div className="px-4 py-3 border-b border-border bg-card">
          <h3 className="text-sm font-semibold text-foreground">قائمة الخدمات</h3>
        </div>

        {loading && services.length === 0 ? (
          <AdminTableSkeleton rows={7} label="جاري تحميل الخدمات…" />
        ) : filteredServices.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground">
            <Scissors className="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p className="text-sm">
              {searchTerm || selectedCategory ? 'لا توجد خدمات مطابقة للبحث' : 'لا توجد خدمات بعد'}
            </p>
          </div>
        ) : (
          <>
          {/* Mobile cards (<md): same data/actions as the 10-column table below. */}
          <div className="space-y-3 p-3 md:hidden">
            {filteredServices.map((service) => {
              const q = serviceDataQuality(service);
              const durationValue = durationEdits[service.ProID] ?? (service.DurationMinutes !== null && service.DurationMinutes !== undefined ? String(service.DurationMinutes) : '');
              const durationDirty = durationEdits[service.ProID] !== undefined && durationEdits[service.ProID] !== String(service.DurationMinutes ?? '');
              const parsedDuration = durationValue.trim() === '' ? null : parseInt(durationValue);
              const durationInvalid = durationDirty && parsedDuration !== null && (isNaN(parsedDuration) || parsedDuration < 5 || parsedDuration > 240);
              const deleted = isServiceSoftDeleted(service);
              return (
                <article key={service.ProID} className="space-y-3 rounded-xl border border-border bg-card p-3">
                  <div className="flex items-start gap-3">
                    {service.ImageUrl ? (
                      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-md border border-border bg-muted">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img loading="lazy" decoding="async" src={service.ImageUrl} alt={service.ProName} className="h-full w-full object-cover" />
                      </div>
                    ) : (
                      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md border border-dashed border-border bg-muted">
                        <ImageIcon className="h-5 w-5 text-muted-foreground" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <h4 className="break-words font-medium text-foreground">{service.ProName}</h4>
                      {service.ProNameAr && (
                        <div className="mt-0.5 break-words text-sm text-muted-foreground">{service.ProNameAr}</div>
                      )}
                      <div className="mt-1 font-mono text-xs text-muted-foreground">
                        #<bdi>{service.ProID}</bdi>
                      </div>
                    </div>
                    <Badge variant={deleted ? 'destructive' : 'default'} className="shrink-0 text-xs">
                      {deleted ? 'محذوفة' : 'نشطة'}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {q.isProduct ? (
                      <Badge variant="outline" className="text-[10px] border-info/30 text-info">منتج</Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10px] border-border text-foreground">خدمة</Badge>
                    )}
                    {q.missingDuration && (
                      <Badge variant="outline" className="text-[10px] border-warning/30 text-warning">بلا مدة</Badge>
                    )}
                    {q.invalidPrice && (
                      <Badge variant="outline" className="text-[10px] border-destructive/30 text-destructive">سعر غير صالح</Badge>
                    )}
                    <Badge
                      variant="outline"
                      className={q.publicBookable
                        ? 'text-[10px] border-success/30 text-success'
                        : 'text-[10px] border-border text-muted-foreground'}
                    >
                      {q.publicBookable ? 'حجز عام' : 'غير عام'}
                    </Badge>
                  </div>

                  <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                    <MobileField label="الفئة">
                      <CategoryBadge name={service.CatName} size="sm" />
                    </MobileField>
                    <MobileField label="المبيعات">
                      <bdi>{service.SalesCount}</bdi>
                    </MobileField>
                    <MobileField label="السعر">
                      <bdi>{service.SPrice1} جنيه</bdi>
                    </MobileField>
                    <MobileField label="العمولة">
                      <bdi>{service.Bonus} جنيه</bdi>
                    </MobileField>
                  </dl>

                  {/* Inline duration edit — same state/save as the desktop cell. */}
                  <div>
                    <label htmlFor={`service-duration-${service.ProID}`} className="text-[11px] text-muted-foreground">
                      مدة الخدمة (دقيقة)
                    </label>
                    <div className="mt-1 flex items-stretch gap-2">
                      <Input
                        id={`service-duration-${service.ProID}`}
                        type="number"
                        inputMode="numeric"
                        dir="ltr"
                        min={5} max={240}
                        placeholder="افتراضي"
                        value={durationValue}
                        onChange={e => setDurationEdits(prev => ({ ...prev, [service.ProID]: e.target.value }))}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && durationDirty && !durationInvalid) {
                            e.preventDefault();
                            void saveDurationMinutes(service);
                          }
                        }}
                        aria-invalid={durationInvalid || undefined}
                        className="min-h-11 min-w-0 flex-1 bg-muted border-border text-center text-base text-foreground"
                      />
                      {durationDirty && (
                        <>
                          <Button
                            type="button"
                            onClick={() => void saveDurationMinutes(service)}
                            disabled={!!durationSaving[service.ProID] || durationInvalid}
                            className="min-h-11 shrink-0 gap-1.5 px-4"
                          >
                            {durationSaving[service.ProID]
                              ? <Loader2 className="h-4 w-4 animate-spin" />
                              : <CheckCircle2 className="h-4 w-4" />}
                            حفظ المدة
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            aria-label="إلغاء تعديل المدة"
                            title="إلغاء تعديل المدة"
                            disabled={!!durationSaving[service.ProID]}
                            onClick={() => setDurationEdits(prev => { const n = { ...prev }; delete n[service.ProID]; return n; })}
                            className="min-h-11 min-w-11 shrink-0 border-border p-0"
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </>
                      )}
                    </div>
                    <p className={`mt-1 text-xs ${durationInvalid ? 'text-destructive' : 'text-muted-foreground'}`}>
                      {durationInvalid
                        ? 'مدة الخدمة يجب أن تكون بين 5 و 240 دقيقة'
                        : 'اتركها فارغة لاستخدام المدة الافتراضية (5–240 دقيقة).'}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => openServiceModal(service)}
                      className="min-h-11 gap-1.5 border-border"
                    >
                      <Edit2 className="h-4 w-4" />
                      تعديل
                    </Button>
                    {deleted ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => openRestoreConfirm(service)}
                        className="min-h-11 gap-1.5 border-border text-success hover:bg-success/20"
                      >
                        <RotateCcw className="h-4 w-4" />
                        استعادة
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => deleteService(service.ProID)}
                        className="min-h-11 gap-1.5 border-border text-destructive hover:bg-destructive/20"
                      >
                        <Trash2 className="h-4 w-4" />
                        حذف
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => openBarberDurModal(service)}
                      className="col-span-2 min-h-11 gap-1.5 border-border text-warning hover:bg-warning/20"
                    >
                      <Clock className="h-4 w-4" />
                      تخصيص مدة الصنايعية
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>

          <div className="hidden md:block">
          <Table>
            <TableHeader>
              <TableRow className="border-border">
                <TableHead className="text-right text-muted-foreground">#</TableHead>
                <TableHead className="text-right text-muted-foreground">الخدمة</TableHead>
                <TableHead className="text-right text-muted-foreground w-14">صورة</TableHead>
                <TableHead className="text-right text-muted-foreground">الفئة</TableHead>
                <TableHead className="text-right text-muted-foreground">السعر</TableHead>
                <TableHead className="text-right text-muted-foreground">العمولة</TableHead>
                <TableHead className="text-right text-muted-foreground">مدة الخدمة</TableHead>
                <TableHead className="text-right text-muted-foreground">المبيعات</TableHead>
                <TableHead className="text-right text-muted-foreground">الحالة</TableHead>
                <TableHead className="text-right text-muted-foreground">إجراءات</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredServices.map((service) => (
                <TableRow key={service.ProID} className="border-border hover:bg-surface-muted">
                  <TableCell className="text-muted-foreground font-mono text-xs">{service.ProID}</TableCell>
                  <TableCell>
                    <div>
                      <span className="font-medium text-foreground">{service.ProName}</span>
                      {service.ProNameAr && (
                        <div className="text-sm text-muted-foreground mt-1">{service.ProNameAr}</div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {service.ImageUrl ? (
                      <div className="h-10 w-10 rounded-md overflow-hidden border border-border bg-muted">
                        <img loading="lazy" decoding="async"
                          src={service.ImageUrl}
                          alt={service.ProName}
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ) : (
                      <div className="h-10 w-10 rounded-md border border-dashed border-border bg-muted flex items-center justify-center">
                        <ImageIcon className="w-4 h-4 text-muted-foreground" />
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <CategoryBadge name={service.CatName} size="sm" />
                  </TableCell>
                  <TableCell className="text-foreground"><bdi>{service.SPrice1} جنيه</bdi></TableCell>
                  <TableCell className="text-foreground"><bdi>{service.Bonus} جنيه</bdi></TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="number" inputMode="decimal"
                        min={5} max={240}
                        placeholder="افتراضي"
                        value={durationEdits[service.ProID] ?? (service.DurationMinutes !== null && service.DurationMinutes !== undefined ? String(service.DurationMinutes) : '')}
                        onChange={e => setDurationEdits(prev => ({ ...prev, [service.ProID]: e.target.value }))}
                        className="h-11 w-24 text-base sm:h-7 sm:w-20 sm:text-xs bg-muted border-border text-foreground text-center"
                      />
                      <span className="text-xs text-muted-foreground">د</span>
                      {durationEdits[service.ProID] !== undefined && durationEdits[service.ProID] !== String(service.DurationMinutes ?? '') && (
                        <button
                          onClick={() => saveDurationMinutes(service)}
                          disabled={!!durationSaving[service.ProID]}
                          className="grid min-h-11 min-w-11 place-items-center text-base text-warning hover:text-warning disabled:opacity-50 sm:min-h-0 sm:min-w-0 sm:text-xs"
                        >
                          {durationSaving[service.ProID] ? <Loader2 className="w-3 h-3 animate-spin" /> : '✓'}
                        </button>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-foreground"><bdi>{service.SalesCount}</bdi></TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1 items-center">
                      <Badge 
                        variant={isServiceSoftDeleted(service) ? "destructive" : "default"}
                        className="text-xs"
                      >
                        {isServiceSoftDeleted(service) ? "محذوفة" : "نشطة"}
                      </Badge>
                      {(() => {
                        const q = serviceDataQuality(service);
                        return (
                          <>
                            {q.isProduct ? (
                              <Badge variant="outline" className="text-[10px] border-info/30 text-info">
                                منتج
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-[10px] border-border text-foreground">
                                خدمة
                              </Badge>
                            )}
                            {q.missingDuration && (
                              <Badge variant="outline" className="text-[10px] border-warning/30 text-warning">
                                بلا مدة
                              </Badge>
                            )}
                            {q.invalidPrice && (
                              <Badge variant="outline" className="text-[10px] border-destructive/30 text-destructive">
                                سعر غير صالح
                              </Badge>
                            )}
                            <Badge
                              variant="outline"
                              className={
                                q.publicBookable
                                  ? 'text-[10px] border-success/30 text-success'
                                  : 'text-[10px] border-border text-muted-foreground'
                              }
                            >
                              {q.publicBookable ? 'حجز عام' : 'غير عام'}
                            </Badge>
                          </>
                        );
                      })()}
                    </div>
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm" aria-label={`إجراءات خدمة ${service.ProName}`} className="min-h-11 min-w-11 p-0 md:h-8 md:w-8 md:min-h-0 md:min-w-0">
                          <MoreVertical className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="bg-muted border-border">
                        <DropdownMenuItem
                          onClick={() => moveService(service, 'up')}
                          className="text-foreground hover:bg-surface-muted"
                        >
                          <ChevronUp className="w-4 h-4 ml-2" />
                          تحريك لأعلى
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => moveService(service, 'down')}
                          className="text-foreground hover:bg-surface-muted"
                        >
                          <ChevronDown className="w-4 h-4 ml-2" />
                          تحريك لأسفل
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => openServiceModal(service)}
                          className="text-foreground hover:bg-surface-muted"
                        >
                          <Edit2 className="w-4 h-4 ml-2" />
                          تعديل
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => openBarberDurModal(service)}
                          className="text-warning hover:bg-warning/20"
                        >
                          <Clock className="w-4 h-4 ml-2" />
                          تخصيص مدة الصنايعية
                        </DropdownMenuItem>
                        {isServiceSoftDeleted(service) ? (
                          <DropdownMenuItem
                            onClick={() => openRestoreConfirm(service)}
                            className="text-success hover:bg-success/20"
                          >
                            <RotateCcw className="w-4 h-4 ml-2" />
                            استعادة
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem
                            onClick={() => deleteService(service.ProID)}
                            className="text-destructive hover:bg-destructive/20"
                          >
                            <Trash2 className="w-4 h-4 ml-2" />
                            حذف
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
          </>
        )}
      </div>

      {/* Categories Section */}
      <div className="rounded-xl border border-border overflow-hidden">
        <div className="px-4 py-3 border-b border-border bg-card flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">الفئات وترتيب العرض</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              الأسهم أو رقم الظهور (1 = أول فئة). اكتب الرقم ثم Enter أو اخرج من الحقل
              {reorderSaving ? ' — جاري الحفظ...' : ''}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 gap-2 border-border hover:bg-surface-muted shrink-0 md:min-h-0"
            onClick={() => openCategoryModal()}
          >
            <FolderPlus className="w-4 h-4" />
            إضافة فئة
          </Button>
        </div>

        {categories.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground">
            <FolderOpen className="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p className="text-sm">لا توجد فئات بعد</p>
          </div>
        ) : (
          <div className="space-y-2 p-4">
            {sortedCategories.map((category, index, sorted) => {
              const theme = getCategoryTheme(category.CatName, category.CatID);
              const isFirst = index === 0;
              const isLast = index === sorted.length - 1;
              const positionValue =
                positionDrafts[category.CatID] !== undefined
                  ? positionDrafts[category.CatID]
                  : String(index + 1);
              return (
                <div
                  key={category.CatID}
                  className="rounded-xl p-3 transition-all duration-200"
                  style={theme.cardStyle}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex flex-col gap-0.5 shrink-0">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isFirst || reorderSaving}
                          onClick={() => moveCategory(category.CatID, 'up')}
                          className="min-h-11 min-w-11 p-0 text-foreground hover:bg-surface-muted disabled:opacity-30 md:min-h-7 md:min-w-7"
                          title="تحريك لأعلى (يعرض أولاً)"
                        >
                          <ChevronUp className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isLast || reorderSaving}
                          onClick={() => moveCategory(category.CatID, 'down')}
                          className="min-h-11 min-w-11 p-0 text-foreground hover:bg-surface-muted disabled:opacity-30 md:min-h-7 md:min-w-7"
                          title="تحريك لأسفل"
                        >
                          <ChevronDown className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="flex flex-col items-center gap-0.5 shrink-0">
                        <span className="text-[10px] text-muted-foreground">ترتيب</span>
                        <Input
                          type="number" inputMode="decimal"
                          min={1}
                          max={sorted.length}
                          disabled={reorderSaving}
                          value={positionValue}
                          onChange={(e) =>
                            setPositionDrafts((prev) => ({
                              ...prev,
                              [category.CatID]: e.target.value,
                            }))
                          }
                          onBlur={() => setCategoryPosition(category.CatID, positionValue)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.currentTarget.blur();
                            }
                          }}
                          className="min-h-11 w-16 text-center bg-muted border-border text-foreground text-base font-mono px-1 md:min-h-8 md:w-14 md:text-sm"
                          title={`اكتب رقم من 1 إلى ${sorted.length}`}
                          aria-label={`ترتيب ظهور ${category.CatName}`}
                        />
                      </div>
                      <div style={{ width: 4, alignSelf: 'stretch', borderRadius: '9999px', ...theme.dotStyle }} />
                      <div
                        style={{ width: 40, height: 40, borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, flexShrink: 0, ...theme.iconStyle }}
                      >
                        {theme.emoji}
                      </div>
                      <div className="min-w-0">
                        <h4 style={{ fontWeight: 700, fontSize: 14, color: theme.color }}>{category.CatName}</h4>
                        {category.IsActive === false && (
                          <Badge variant="outline" className="mt-1 text-[10px] border-warning/30 text-warning">
                            موقوف — مش ظاهر في الحجز
                          </Badge>
                        )}
                        <p className="text-xs text-muted-foreground mt-0.5">
                          <span style={{ fontWeight: 600, color: theme.color }}>{category.ServiceCount}</span>
                          {' '}خدمة
                          <span className="text-muted-foreground mx-1">·</span>
                          موضع {index + 1} من {sorted.length}
                        </p>
                      </div>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm" aria-label={`إجراءات تصنيف ${category.CatName}`} className="min-h-11 min-w-11 p-0 opacity-50 hover:opacity-100 shrink-0 md:min-h-8 md:min-w-8">
                          <MoreVertical className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="bg-muted border-border">
                        <DropdownMenuItem
                          onClick={() => openCategoryModal(category)}
                          className="text-foreground hover:bg-surface-muted"
                        >
                          <Edit2 className="w-4 h-4 ml-2" />
                          تعديل
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => toggleCategoryActive(category)}
                          disabled={categorySaving}
                          className="text-foreground hover:bg-surface-muted"
                        >
                          {category.IsActive === false ? <Eye className="w-4 h-4 ml-2" /> : <EyeOff className="w-4 h-4 ml-2" />}
                          {category.IsActive === false ? 'تشغيل التصنيف' : 'إيقاف التصنيف'}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => deleteCategory(category.CatID)}
                          className="text-destructive hover:bg-destructive/20"
                        >
                          <Trash2 className="w-4 h-4 ml-2" />
                          حذف
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Service Modal */}
      <Dialog open={serviceModalOpen} onOpenChange={setServiceModalOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl">
              {editingService ? 'تعديل الخدمة' : 'خدمة جديدة'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="serviceName">اسم الخدمة *</Label>
              <Input
                id="serviceName"
                value={serviceFormData.ProName}
                onChange={(e) => setServiceFormData({...serviceFormData, ProName: e.target.value})}
                className="bg-muted border-border text-foreground"
                placeholder="أدخل اسم الخدمة"
              />
            </div>
            <div>
              <Label htmlFor="serviceNameAr">اسم الخدمة بالعربي</Label>
              <Input
                id="serviceNameAr"
                value={serviceFormData.ProNameAr}
                onChange={(e) => setServiceFormData({...serviceFormData, ProNameAr: e.target.value})}
                className="bg-muted border-border text-foreground"
                placeholder="أدخل اسم الخدمة بالعربي"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="price">السعر *</Label>
                <Input
                  id="price"
                  type="number" inputMode="decimal"
                  value={serviceFormData.SPrice1}
                  onChange={(e) => setServiceFormData({...serviceFormData, SPrice1: parseFloat(e.target.value) || 0})}
                  className="bg-muted border-border text-foreground"
                  placeholder="0"
                />
              </div>
              <div>
                <Label htmlFor="bonus">العمولة</Label>
                <Input
                  id="bonus"
                  type="number" inputMode="decimal"
                  value={serviceFormData.Bonus}
                  onChange={(e) => setServiceFormData({...serviceFormData, Bonus: parseFloat(e.target.value) || 0})}
                  className="bg-muted border-border text-foreground"
                  placeholder="0"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="catalogItemKind">نوع الصنف *</Label>
              <select id="catalogItemKind" className="w-full h-10 rounded border bg-muted text-foreground px-3"
                value={serviceFormData.ProType}
                disabled={Boolean(editingService && (canonicalCatalogKind(editingService.ProType) || canonicalCatalogKind(editingService.CatType)))}
                onChange={(event) => setServiceFormData({...serviceFormData, ProType: canonicalCatalogKind(event.target.value) ?? ''})}>
                <option value="">اختر نوع الصنف</option>
                <option value="serv">خدمة</option>
                <option value="pro">منتج</option>
              </select>
            </div>
            <div>
              <Label htmlFor="category">الفئة</Label>
              {isClient ? (
                <Select 
                  value={serviceFormData.CatID?.toString() || 'none'} 
                  onValueChange={(value) => setServiceFormData({...serviceFormData, CatID: value === 'none' ? null : parseInt(value)})}
                >
                  <SelectTrigger className="bg-muted border-border text-foreground">
                    <SelectValue placeholder="اختر الفئة" />
                  </SelectTrigger>
                  <SelectContent className="bg-muted border-border">
                    <SelectItem value="none" className="text-foreground">بدون فئة</SelectItem>
                    {categories.map(cat => (
                      <SelectItem key={cat.CatID} value={cat.CatID.toString()} className="text-foreground">
                        {cat.CatName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <div className="w-full h-10 bg-muted border-border text-foreground flex items-center px-3 rounded">
                  اختر الفئة
                </div>
              )}
            </div>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="imageUrl" className="flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-warning" />
                  صورة الخدمة
                </Label>
                {serviceFormData.ImageUrl.trim() && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setServiceFormData({ ...serviceFormData, ImageUrl: '' })}
                    className="min-h-11 px-2 text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/20 md:min-h-7"
                  >
                    <X className="w-3.5 h-3.5 ml-1" />
                    مسح الصورة
                  </Button>
                )}
              </div>
              <Input
                id="imageUrl"
                value={serviceFormData.ImageUrl}
                onChange={(e) => setServiceFormData({ ...serviceFormData, ImageUrl: e.target.value })}
                className="bg-muted border-border text-foreground font-mono text-xs"
                placeholder="https://res.cloudinary.com/... أو /services/haircut.jpg"
                dir="ltr"
              />

              <div className="flex flex-wrap items-center gap-2">
                <Label
                  htmlFor="serviceImageFile"
                  className={`inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 py-2 text-xs cursor-pointer hover:bg-surface-muted md:min-h-0 ${
                    uploadingServiceImage || serviceSaving ? 'opacity-60 pointer-events-none' : ''
                  }`}
                >
                  {uploadingServiceImage ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ImageIcon className="w-3.5 h-3.5 text-warning" />
                  )}
                  {uploadingServiceImage ? 'جاري الرفع على Cloudinary...' : 'رفع صورة من الجهاز'}
                </Label>
                <input
                  id="serviceImageFile"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="sr-only"
                  disabled={uploadingServiceImage || serviceSaving}
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    e.target.value = '';
                    void handleServiceImageUpload(file);
                  }}
                />
                <span className="text-[11px] text-muted-foreground">JPG / PNG / WebP — حتى 5MB</span>
              </div>
              {serviceImageUploadError && (
                <p className="text-xs text-destructive">{serviceImageUploadError}</p>
              )}
              <p className="text-xs text-muted-foreground leading-relaxed">
                ارفع صورة من الجهاز (Cloudinary) أو الصق رابط https — أو اختر من صور المشروع أدناه.
                بعد الحفظ تظهر في API الحجز العام.
              </p>

              {serviceFormData.ImageUrl.trim() ? (
                <div className="rounded-lg border border-border overflow-hidden bg-muted">
                  <div className="px-3 py-2 border-b border-border text-xs text-muted-foreground">معاينة الصورة</div>
                  <div className="relative h-36 bg-card">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img loading="lazy" decoding="async"
                      src={serviceFormData.ImageUrl.trim()}
                      alt="معاينة صورة الخدمة"
                      className="h-full w-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.opacity = '0.25';
                      }}
                    />
                  </div>
                  <div className="px-3 py-2 text-xs text-muted-foreground font-mono truncate" dir="ltr">
                    {serviceFormData.ImageUrl.trim()}
                  </div>
                </div>
              ) : (
                <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-border bg-muted text-muted-foreground">
                  <div className="flex flex-col items-center gap-1 text-xs">
                    <ImageIcon className="w-5 h-5 opacity-50" />
                    <span>لا توجد صورة محددة</span>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">اختيار سريع من الصور المتاحة (محلي)</Label>
                <div className="grid grid-cols-4 gap-2">
                  {SERVICE_IMAGE_PRESETS.map((preset) => {
                    const isSelected = serviceFormData.ImageUrl.trim() === preset.path;
                    return (
                      <button
                        key={preset.path}
                        type="button"
                        title={preset.label}
                        onClick={() => setServiceFormData({ ...serviceFormData, ImageUrl: preset.path })}
                        className={`group relative overflow-hidden rounded-lg border transition-all ${
                          isSelected
                            ? 'border-warning/30 ring-1 ring-warning/50'
                            : 'border-border hover:border-border'
                        }`}
                      >
                        <div className="aspect-4/3 bg-muted">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img loading="lazy" decoding="async"
                            src={preset.path}
                            alt={preset.label}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <div className="absolute inset-x-0 bottom-0 bg-black/70 px-1 py-0.5 text-[9px] text-white truncate">
                          {preset.label}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Execution steps */}
            <div className="space-y-3 border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ListOrdered className="w-4 h-4 text-warning" />
                  <Label className="text-base">خطوات التنفيذ</Label>
                  <Badge variant="outline" className="text-[10px] border-border text-foreground">
                    {executionSteps.length} مرحلة
                  </Badge>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={executionSteps.length === 0 || stepsLoading}
                    onClick={() => setStepsPreviewOpen(true)}
                    className="min-h-11 px-2 text-xs text-foreground hover:text-foreground hover:bg-surface-muted md:min-h-8"
                  >
                    <Eye className="w-3.5 h-3.5 ml-1" />
                    استعراض
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={stepsLoading || serviceSaving}
                    onClick={() => setExecutionSteps((prev) => [...prev, emptyExecutionStep()])}
                    className="min-h-11 border-border text-xs hover:bg-surface-muted md:min-h-8"
                  >
                    <Plus className="w-3.5 h-3.5 ml-1" />
                    إضافة مرحلة
                  </Button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                عرّف مراحل تنفيذ الخدمة بالتفصيل (عنوان + وصف) لاستعراضها داخلياً من الأدمن.
              </p>

              {stepsLoading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground py-4 justify-center">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  جاري تحميل الخطوات...
                </div>
              ) : executionSteps.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border bg-muted px-4 py-6 text-center text-xs text-muted-foreground">
                  لا توجد مراحل بعد — أضف مرحلة لبدء توثيق خطوات التنفيذ
                </div>
              ) : (
                <div className="space-y-3">
                  {executionSteps.map((step, index) => (
                    <div
                      key={step.key}
                      className="rounded-lg border border-border bg-background p-3 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-warning">
                          المرحلة {index + 1}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={index === 0}
                            onClick={() => moveExecutionStep(index, -1)}
                            className="min-h-11 min-w-11 p-0 text-muted-foreground hover:text-foreground md:min-h-7 md:min-w-7"
                            title="تحريك لأعلى"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={index === executionSteps.length - 1}
                            onClick={() => moveExecutionStep(index, 1)}
                            className="min-h-11 min-w-11 p-0 text-muted-foreground hover:text-foreground md:min-h-7 md:min-w-7"
                            title="تحريك لأسفل"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => removeExecutionStep(step.key)}
                            className="min-h-11 min-w-11 p-0 text-destructive hover:text-destructive hover:bg-destructive/20 md:min-h-7 md:min-w-7"
                            title="حذف المرحلة"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <Label className="text-[11px] text-muted-foreground">العنوان (عربي)</Label>
                          <Input
                            value={step.TitleAr}
                            onChange={(e) => updateExecutionStep(step.key, { TitleAr: e.target.value })}
                            className="min-h-11 bg-muted border-border text-foreground text-base md:min-h-8 md:text-sm"
                            placeholder="مثال: غسيل الشعر"
                          />
                        </div>
                        <div>
                          <Label className="text-[11px] text-muted-foreground">Title (EN)</Label>
                          <Input
                            value={step.TitleEn}
                            onChange={(e) => updateExecutionStep(step.key, { TitleEn: e.target.value })}
                            className="min-h-11 bg-muted border-border text-foreground text-base md:min-h-8 md:text-sm"
                            placeholder="e.g. Hair wash"
                            dir="ltr"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <Label className="text-[11px] text-muted-foreground">التفصيل (عربي)</Label>
                          <Textarea
                            value={step.DetailAr}
                            onChange={(e) => updateExecutionStep(step.key, { DetailAr: e.target.value })}
                            className="bg-muted border-border text-foreground text-sm min-h-18"
                            placeholder="وصف تفصيلي لكيفية تنفيذ هذه المرحلة..."
                          />
                        </div>
                        <div>
                          <Label className="text-[11px] text-muted-foreground">Detail (EN)</Label>
                          <Textarea
                            value={step.DetailEn}
                            onChange={(e) => updateExecutionStep(step.key, { DetailEn: e.target.value })}
                            className="bg-muted border-border text-foreground text-sm min-h-18"
                            placeholder="Detailed description of this stage..."
                            dir="ltr"
                          />
                        </div>
                      </div>
                      <div className="max-w-40">
                        <Label className="text-[11px] text-muted-foreground flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          مدة تقديرية (د)
                        </Label>
                        <Input
                          type="number" inputMode="decimal"
                          min={1}
                          max={1440}
                          value={step.DurationMinutes}
                          onChange={(e) =>
                            updateExecutionStep(step.key, { DurationMinutes: e.target.value })
                          }
                          className="min-h-11 bg-muted border-border text-foreground text-base md:min-h-8 md:text-sm"
                          placeholder="اختياري"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Switch
                id="active"
                checked={serviceFormData.isActive}
                onCheckedChange={(checked) => setServiceFormData({...serviceFormData, isActive: checked})}
              />
              <Label htmlFor="active">خدمة نشطة</Label>
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-6">
            <Button
              variant="outline"
              onClick={() => setServiceModalOpen(false)}
              className="border-border hover:bg-surface-muted"
            >
              إلغاء
            </Button>
            <Button
              onClick={saveService}
              disabled={serviceSaving || stepsLoading}
              className="bg-primary hover:bg-primary/85 text-primary-foreground"
            >
              {serviceSaving ? (
                <>
                  <Loader2 className="w-4 h-4 ml-2 animate-spin" />
                  جاري الحفظ...
                </>
              ) : (
                editingService ? 'تحديث' : 'إضافة'
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Execution steps preview */}
      <Dialog open={stepsPreviewOpen} onOpenChange={setStepsPreviewOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl flex items-center gap-2">
              <ListOrdered className="w-5 h-5 text-warning" />
              استعراض خطوات التنفيذ
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {serviceFormData.ProNameAr?.trim() || serviceFormData.ProName || 'الخدمة'}
            <span className="text-muted-foreground mx-1.5">·</span>
            {executionSteps.length} مرحلة
          </p>
          {executionSteps.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">لا توجد مراحل للعرض</p>
          ) : (
            <ol className="relative space-y-0 border-r border-border mr-3 pr-5">
              {executionSteps.map((step, index) => {
                const title = step.TitleAr.trim() || step.TitleEn.trim() || `المرحلة ${index + 1}`;
                const detail = step.DetailAr.trim() || step.DetailEn.trim();
                return (
                  <li key={step.key} className="relative pb-6 last:pb-0">
                    <span className="absolute -right-[1.4rem] top-0 flex h-6 w-6 items-center justify-center rounded-full bg-warning text-[11px] font-bold text-warning-foreground ring-4 ring-card">
                      {index + 1}
                    </span>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="font-semibold text-foreground text-sm">{title}</h4>
                        {step.DurationMinutes.trim() && (
                          <Badge variant="outline" className="text-[10px] border-border text-muted-foreground">
                            <Clock className="w-3 h-3 ml-1" />
                            {step.DurationMinutes} د
                          </Badge>
                        )}
                      </div>
                      {step.TitleEn.trim() && step.TitleAr.trim() && (
                        <p className="text-xs text-muted-foreground" dir="ltr">{step.TitleEn}</p>
                      )}
                      {detail ? (
                        <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">{detail}</p>
                      ) : (
                        <p className="text-xs text-muted-foreground">بدون تفصيل</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          <div className="flex justify-end mt-4">
            <Button
              variant="outline"
              onClick={() => setStepsPreviewOpen(false)}
              className="border-border hover:bg-surface-muted"
            >
              إغلاق
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Category Modal */}
      <Dialog open={categoryModalOpen} onOpenChange={setCategoryModalOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl">
              {editingCategory ? 'تعديل الفئة' : 'فئة جديدة'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="categoryName">اسم الفئة *</Label>
              <Input
                id="categoryName"
                value={categoryFormData.CatName}
                onChange={(e) => setCategoryFormData({...categoryFormData, CatName: e.target.value})}
                className="bg-muted border-border text-foreground"
                placeholder="أدخل اسم الفئة"
              />
            </div>
            <div>
              <Label htmlFor="categoryDescription">الوصف</Label>
              <Textarea
                id="categoryDescription"
                value={categoryFormData.Description}
                onChange={(e) => setCategoryFormData({...categoryFormData, Description: e.target.value})}
                className="bg-muted border-border text-foreground"
                placeholder="وصف الفئة (اختياري)"
                rows={3}
              />
            </div>
            <div className="flex items-center gap-2">
              <Switch
                id="categoryActive"
                checked={categoryFormData.isActive}
                onCheckedChange={(checked) => setCategoryFormData({...categoryFormData, isActive: checked})}
              />
              <Label htmlFor="categoryActive">فئة نشطة</Label>
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-6">
            <Button
              variant="outline"
              onClick={() => setCategoryModalOpen(false)}
              className="border-border hover:bg-surface-muted"
            >
              إلغاء
            </Button>
            <Button
              onClick={saveCategory}
              disabled={categorySaving}
              className="bg-primary hover:bg-primary/85 text-primary-foreground"
            >
              {categorySaving ? (
                <>
                  <Loader2 className="w-4 h-4 ml-2 animate-spin" />
                  جاري الحفظ...
                </>
              ) : (
                editingCategory ? 'تحديث' : 'إضافة'
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Restore soft-deleted service */}
      <Dialog
        open={restoreConfirmOpen}
        onOpenChange={(open) => {
          if (restoreSaving) return;
          setRestoreConfirmOpen(open);
          if (!open) setRestoreTarget(null);
        }}
      >
        <DialogContent className="bg-card border-border text-foreground sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl">استعادة الخدمة</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-foreground leading-relaxed">
            هل تريد استعادة الخدمة
            {restoreTarget ? (
              <> «<span className="text-foreground font-medium">{restoreTarget.ProName}</span>» </>
            ) : (
              ' '
            )}
            وإعادتها إلى الحالة النشطة؟ لن يتم إنشاء سجل جديد.
          </p>
          {restoreTarget && !serviceDataQuality({ ...restoreTarget, isDeleted: false }).publicBookable && (
            <p className="text-xs text-warning mt-3 leading-relaxed border border-warning/50 rounded-md p-2 bg-warning-soft">
              الاستعادة لا تتجاوز قواعد الحجز العام. هذه الخدمة لن تظهر في كتالوج الحجز العام حتى تكتمل
              المدة والسعر والتصنيف كخدمة صالون (وليست منتجًا أو صف اختبار).
            </p>
          )}
          <div className="flex justify-end gap-2 mt-6">
            <Button
              variant="outline"
              onClick={() => {
                if (restoreSaving) return;
                setRestoreConfirmOpen(false);
                setRestoreTarget(null);
              }}
              disabled={restoreSaving}
              className="border-border hover:bg-surface-muted"
            >
              إلغاء
            </Button>
            <Button
              onClick={confirmRestoreService}
              disabled={restoreSaving}
              className="bg-success hover:bg-success/85 text-success-foreground"
            >
              {restoreSaving ? (
                <>
                  <Loader2 className="w-4 h-4 ml-2 animate-spin" />
                  جاري الاستعادة...
                </>
              ) : (
                <>
                  <RotateCcw className="w-4 h-4 ml-2" />
                  تأكيد الاستعادة
                </>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Toasts */}
      <div className="fixed bottom-4 left-4 z-[100] flex flex-col gap-2 max-w-sm">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg ${
              toast.type === 'success'
                ? 'bg-success-soft border-success/40 text-success'
                : 'bg-destructive-soft border-destructive/40 text-destructive'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
'use client';

import { canonicalCatalogKind, type CatalogItemKind } from '@/lib/catalog/catalogItemKind';

import { useState, useEffect, useCallback, useRef, type ReactNode } from 'react';
import {
  Scissors, Plus, Edit2, Trash2, Loader2, FolderOpen,
  FolderPlus, Settings, Search, Clock, MoreVertical, Users,
  ImageIcon, X, ChevronUp, ChevronDown, RotateCcw, CheckCircle2, AlertTriangle,
  Eye, EyeOff, ListOrdered,
} from 'lucide-react';
import { SERVICE_IMAGE_PRESETS } from '@/lib/serviceImages';
import {
  evaluateServiceEligibility,
  isRetailProductClassification,
} from '@/lib/booking/publicBookingServicePolicy';
import PageHeader from '@/components/shared/PageHeader';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import KpiCard from '@/components/shared/KpiCard';
import { AdminTableSkeleton } from '@/components/shared/AdminPageSkeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { CategoryBadge } from '@/components/shared/CategoryBadge';
import { getCategoryTheme } from '@/lib/categoryTheme';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';

/** Labelled field inside a mobile card (the desktop table keeps its columns). */
function MobileField({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 min-w-0 break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

function isServiceSoftDeleted(service: { isDeleted?: boolean | number | null }): boolean {
  return Number(service.isDeleted) === 1 || service.isDeleted === true;
}

function serviceDataQuality(service: Service) {
  const eligibility = evaluateServiceEligibility({
    ProID: service.ProID,
    ProName: service.ProName,
    ProNameAr: service.ProNameAr,
    SPrice1: service.SPrice1,
    DurationMinutes: service.DurationMinutes,
    isDeleted: service.isDeleted,
    ProType: service.ProType,
    CatID: service.CatID,
    CatName: service.CatName,
    CatType: service.CatType,
  });
  const missingDuration =
    service.DurationMinutes == null ||
    !Number.isFinite(Number(service.DurationMinutes)) ||
    Number(service.DurationMinutes) <= 0;
  const invalidPrice =
    service.SPrice1 == null ||
    !Number.isFinite(Number(service.SPrice1)) ||
    Number(service.SPrice1) < 0 ||
    Number(service.SPrice1) === 0;
  const isProduct = isRetailProductClassification({
    ProType: service.ProType,
    CatType: service.CatType,
    CatName: service.CatName,
  });
  return {
    eligibility,
    missingDuration,
    invalidPrice,
    isProduct,
    publicBookable: eligibility.eligible,
  };
}

interface Service {
  ProID: number;
  ProName: string;
  ProNameAr: string | null;
  SPrice1: number;
  Bonus: number;
  CatID: number | null;
  CatName: string | null;
  CatType?: string | null;
  ProType?: string | null;
  SalesCount: number;
  isDeleted?: boolean;
  DurationMinutes: number | null;
  ImageUrl: string | null;
}

interface BarberDurationItem {
  empId: number;
  empName: string;
  overrideDurationMinutes: number | null;
  effectiveDurationMinutes: number;
  durationSource: string;
  pendingValue: string;
}

interface Category {
  CatID: number;
  CatName: string;
  ServiceCount: number;
  SortOrder: number;
}

interface ServiceFormData {
  ProType: CatalogItemKind | '';
  ProName: string;
  ProNameAr: string;
  SPrice1: number;
  Bonus: number;
  CatID: number | null;
  isActive: boolean;
  ImageUrl: string;
}

interface ExecutionStepDraft {
  key: string;
  TitleAr: string;
  TitleEn: string;
  DetailAr: string;
  DetailEn: string;
  DurationMinutes: string;
}

function emptyExecutionStep(): ExecutionStepDraft {
  return {
    key: `step-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    TitleAr: '',
    TitleEn: '',
    DetailAr: '',
    DetailEn: '',
    DurationMinutes: '',
  };
}

interface CategoryFormData {
  CatName: string;
  Description?: string;
  isActive: boolean;
}

export default function ServicesManagementPage() {
  // State
  const [services, setServices] = useState<Service[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [isClient, setIsClient] = useState(false);

  useEffect(() => {
    setIsClient(true);
  }, []);

  // Service Modal State
  const [serviceModalOpen, setServiceModalOpen] = useState(false);
  const [editingService, setEditingService] = useState<Service | null>(null);
  const [serviceSaving, setServiceSaving] = useState(false);
  const [uploadingServiceImage, setUploadingServiceImage] = useState(false);
  const [serviceImageUploadError, setServiceImageUploadError] = useState('');
  const [serviceFormData, setServiceFormData] = useState<ServiceFormData>({
    ProType: '',
    ProName: '',
    ProNameAr: '',
    SPrice1: 0,
    Bonus: 0,
    CatID: null,
    isActive: true,
    ImageUrl: '',
  });
  const [executionSteps, setExecutionSteps] = useState<ExecutionStepDraft[]>([]);
  const [stepsLoading, setStepsLoading] = useState(false);
  const [stepsPreviewOpen, setStepsPreviewOpen] = useState(false);

  // Duration state per service (inline edit)
  const [durationEdits, setDurationEdits] = useState<Record<number, string>>({});
  const [durationSaving, setDurationSaving] = useState<Record<number, boolean>>({});

  // Barber-duration modal
  const [barberDurModal, setBarberDurModal] = useState(false);
  const [barberDurService, setBarberDurService] = useState<Service | null>(null);
  const [barberDurItems, setBarberDurItems] = useState<BarberDurationItem[]>([]);
  const [barberDurLoading, setBarberDurLoading] = useState(false);
  const [barberDurSaving, setBarberDurSaving] = useState(false);

  // Restore soft-deleted service
  const [restoreTarget, setRestoreTarget] = useState<Service | null>(null);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoreSaving, setRestoreSaving] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description?: string;
    confirmLabel?: string;
    destructive?: boolean;
    reasonLabel?: string;
    onCancel?: () => void;
    run: (reason: string) => void | Promise<void>;
  } | null>(null);
  const [confirmingAction, setConfirmingAction] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; type: 'success' | 'error'; message: string }[]>([]);
  const toastIdRef = useRef(0);

  const addToast = useCallback((type: 'success' | 'error', message: string) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
  }, []);

  const openBarberDurModal = async (service: Service) => {
    setBarberDurService(service);
    setBarberDurModal(true);
    setBarberDurLoading(true);
    try {
      const res = await fetch(`/api/services/${service.ProID}/barber-durations`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل التحميل');
      setBarberDurItems(
        (data.barbers as BarberDurationItem[]).map(b => ({
          ...b,
          pendingValue: b.overrideDurationMinutes !== null ? String(b.overrideDurationMinutes) : '',
        }))
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBarberDurLoading(false);
    }
  };

  const saveBarberDurations = async () => {
    if (!barberDurService) return;
    setBarberDurSaving(true);
    try {
      const items = barberDurItems.map(b => ({
        empId: b.empId,
        durationMinutes: b.pendingValue.trim() === '' ? null : parseInt(b.pendingValue),
      }));
      const res = await fetch(`/api/services/${barberDurService.ProID}/barber-durations`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل الحفظ');
      setBarberDurModal(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBarberDurSaving(false);
    }
  };

  const saveDurationMinutes = async (service: Service) => {
    const raw = durationEdits[service.ProID];
    const val = raw === '' ? null : parseInt(raw);
    if (val !== null && (isNaN(val) || val < 5 || val > 240)) {
      setError('مدة الخدمة يجب أن تكون بين 5 و 240 دقيقة');
      return;
    }
    setDurationSaving(prev => ({ ...prev, [service.ProID]: true }));
    try {
      const res = await fetch(`/api/services/${service.ProID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ durationMinutes: val }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل الحفظ');
      await loadData();
      setDurationEdits(prev => { const n = { ...prev }; delete n[service.ProID]; return n; });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setDurationSaving(prev => ({ ...prev, [service.ProID]: false }));
    }
  };

  // Category Modal State
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [categorySaving, setCategorySaving] = useState(false);
  const [reorderSaving, setReorderSaving] = useState(false);
  /** Draft position inputs (1-based display rank) keyed by CatID */
  const [positionDrafts, setPositionDrafts] = useState<Record<number, string>>({});
  const [categoryFormData, setCategoryFormData] = useState<CategoryFormData>({
    CatName: '',
    Description: '',
    isActive: true,
  });

  // Load data
  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [servicesRes, categoriesRes] = await Promise.all([
        fetch('/api/services'),
        fetch('/api/services/categories'),
      ]);

      const servicesData = await servicesRes.json();
      const categoriesData = await categoriesRes.json();

      if (!servicesRes.ok) throw new Error(servicesData.error || 'خطأ في تحميل الخدمات');
      if (!categoriesRes.ok) throw new Error(categoriesData.error || 'خطأ في تحميل الفئات');

      setServices(Array.isArray(servicesData) ? servicesData : []);
      setCategories(Array.isArray(categoriesData) ? categoriesData : []);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Filter services — hide soft-deleted unless showDeleted is on
  const filteredServices = services.filter(service => {
    if (!showDeleted && isServiceSoftDeleted(service)) return false;
    const matchesSearch = service.ProName.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesCategory = !selectedCategory || selectedCategory === 'all' || service.CatID?.toString() === selectedCategory;
    return matchesSearch && matchesCategory;
  });

  const deletedCount = services.filter(isServiceSoftDeleted).length;

  // Service CRUD operations
  const loadExecutionSteps = useCallback(async (proId: number) => {
    setStepsLoading(true);
    try {
      const res = await fetch(`/api/services/${proId}/steps`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل تحميل خطوات التنفيذ');
      const rows = Array.isArray(data.steps) ? data.steps : [];
      setExecutionSteps(
        rows.map((s: {
          TitleAr?: string | null;
          TitleEn?: string | null;
          DetailAr?: string | null;
          DetailEn?: string | null;
          DurationMinutes?: number | null;
        }, i: number) => ({
          key: `loaded-${proId}-${i}`,
          TitleAr: s.TitleAr ?? '',
          TitleEn: s.TitleEn ?? '',
          DetailAr: s.DetailAr ?? '',
          DetailEn: s.DetailEn ?? '',
          DurationMinutes:
            s.DurationMinutes != null && Number.isFinite(Number(s.DurationMinutes))
              ? String(s.DurationMinutes)
              : '',
        })),
      );
    } catch (e: unknown) {
      setExecutionSteps([]);
      setError(e instanceof Error ? e.message : 'فشل تحميل خطوات التنفيذ');
    } finally {
      setStepsLoading(false);
    }
  }, []);

  const openServiceModal = (service?: Service) => {
    setServiceImageUploadError('');
    setStepsPreviewOpen(false);
    if (service) {
      setEditingService(service);
      setServiceFormData({
        ProType: canonicalCatalogKind(service.ProType) ?? canonicalCatalogKind(service.CatType) ?? '',
        ProName: service.ProName,
        ProNameAr: service.ProNameAr || '',
        SPrice1: service.SPrice1,
        Bonus: service.Bonus,
        CatID: service.CatID,
        isActive: !isServiceSoftDeleted(service),
        ImageUrl: service.ImageUrl || '',
      });
      if (service.DurationMinutes !== null && service.DurationMinutes !== undefined) {
        setDurationEdits(prev => ({ ...prev, [service.ProID]: String(service.DurationMinutes) }));
      }
      setExecutionSteps([]);
      setServiceModalOpen(true);
      void loadExecutionSteps(service.ProID);
    } else {
      setEditingService(null);
      setServiceFormData({
        ProType: '',
        ProName: '',
        ProNameAr: '',
        SPrice1: 0,
        Bonus: 0,
        CatID: null,
        isActive: true,
        ImageUrl: '',
      });
      setExecutionSteps([]);
      setStepsLoading(false);
      setServiceModalOpen(true);
    }
  };

  const updateExecutionStep = (key: string, patch: Partial<ExecutionStepDraft>) => {
    setExecutionSteps((prev) =>
      prev.map((s) => (s.key === key ? { ...s, ...patch } : s)),
    );
  };

  const moveExecutionStep = (index: number, direction: -1 | 1) => {
    setExecutionSteps((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return next;
    });
  };

  const removeExecutionStep = (key: string) => {
    setExecutionSteps((prev) => prev.filter((s) => s.key !== key));
  };

  const handleServiceImageUpload = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setServiceImageUploadError('');
      setUploadingServiceImage(true);
      try {
        const body = new FormData();
        body.append('file', file);
        if (editingService?.ProID) body.append('serviceId', String(editingService.ProID));
        const res = await fetch('/api/admin/services/upload-image', {
          method: 'POST',
          body,
        });
        const data = await res.json();
        if (!res.ok || !data.ok || !data.imageUrl) {
          throw new Error(data.error || 'فشل رفع الصورة');
        }
        setServiceFormData((prev) => ({ ...prev, ImageUrl: String(data.imageUrl) }));
      } catch (e: unknown) {
        setServiceImageUploadError(e instanceof Error ? e.message : 'فشل رفع الصورة');
      } finally {
        setUploadingServiceImage(false);
      }
    },
    [editingService?.ProID],
  );

  const saveService = async () => {
    if (!serviceFormData.ProName.trim()) {
      setError('يجب إدخال اسم الخدمة');
      return;
    }

    if (!serviceFormData.ProType) { setError('اختر نوع الصنف: خدمة أو منتج'); return; }
    setServiceSaving(true);
    try {
      const url = editingService 
        ? `/api/services/${editingService.ProID}`
        : '/api/services';
      
      const method = editingService ? 'PUT' : 'POST';
      
      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(serviceFormData),
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'فشل حفظ الخدمة');
      }

      const proId = editingService?.ProID ?? Number(data.ProID);
      if (!Number.isFinite(proId) || proId <= 0) {
        throw new Error('تعذر تحديد معرف الخدمة بعد الحفظ');
      }

      const stepsPayload = executionSteps.map((s, i) => ({
        TitleAr: s.TitleAr.trim() || null,
        TitleEn: s.TitleEn.trim() || null,
        DetailAr: s.DetailAr.trim() || null,
        DetailEn: s.DetailEn.trim() || null,
        DurationMinutes: s.DurationMinutes.trim() === ''
          ? null
          : parseInt(s.DurationMinutes, 10),
        SortOrder: (i + 1) * 10,
      }));

      const stepsRes = await fetch(`/api/services/${proId}/steps`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ steps: stepsPayload }),
      });
      const stepsData = await stepsRes.json();
      if (!stepsRes.ok) {
        throw new Error(stepsData.error || 'تم حفظ الخدمة لكن فشل حفظ خطوات التنفيذ');
      }

      await loadData();
      setServiceModalOpen(false);
      addToast('success', editingService ? 'تم تحديث الخدمة وخطواتها' : 'تم إضافة الخدمة وخطواتها');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setServiceSaving(false);
    }
  };

  const deleteService = (serviceId: number) => {
    setPendingConfirm({
      title: 'هل أنت متأكد من حذف هذه الخدمة؟',
      confirmLabel: 'حذف',
      destructive: true,
      run: async () => {
    try {
      const response = await fetch(`/api/services/${serviceId}`, {
        method: 'DELETE',
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'فشل حذف الخدمة');
      }

      await loadData();
      addToast('success', 'تم حذف الخدمة');
    } catch (e: any) {
      setError(e.message);
      addToast('error', e.message || 'فشل حذف الخدمة');
    }
      },
    });
  };

  const openRestoreConfirm = (service: Service) => {
    setRestoreTarget(service);
    setRestoreConfirmOpen(true);
  };

  const confirmRestoreService = async () => {
    if (!restoreTarget || restoreSaving) return;
    setRestoreSaving(true);
    try {
      const response = await fetch(`/api/services/${restoreTarget.ProID}/restore`, {
        method: 'PATCH',
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'فشل استعادة الخدمة');
      }
      setRestoreConfirmOpen(false);
      setRestoreTarget(null);
      await loadData();
      addToast(
        'success',
        data.alreadyActive
          ? 'الخدمة كانت نشطة بالفعل'
          : `تم استعادة «${restoreTarget.ProName}» بنجاح`,
      );
    } catch (e: any) {
      addToast('error', e.message || 'فشل استعادة الخدمة');
    } finally {
      setRestoreSaving(false);
    }
  };

  // Category CRUD operations
  const openCategoryModal = (category?: Category) => {
    if (category) {
      setEditingCategory(category);
      setCategoryFormData({
        CatName: category.CatName,
        Description: '',
        isActive: true,
      });
    } else {
      setEditingCategory(null);
      setCategoryFormData({
        CatName: '',
        Description: '',
        isActive: true,
      });
    }
    setCategoryModalOpen(true);
  };

  const saveCategory = async () => {
    if (!categoryFormData.CatName.trim()) {
      setError('يجب إدخال اسم الفئة');
      return;
    }

    setCategorySaving(true);
    try {
      const url = editingCategory 
        ? `/api/services/categories/${editingCategory.CatID}`
        : '/api/services/categories';
      
      const method = editingCategory ? 'PUT' : 'POST';
      
      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(categoryFormData),
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'فشل حفظ الفئة');
      }

      await loadData();
      setCategoryModalOpen(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCategorySaving(false);
    }
  };

  const deleteCategory = (categoryId: number) => {
    setPendingConfirm({
      title: 'هل أنت متأكد من حذف هذه الفئة؟',
      description: 'التصنيف لازم يكون فاضي، ومش هيتم تعديل أو حذف أي خدمة أو موظف مربوط بيه.',
      confirmLabel: 'حذف',
      destructive: true,
      run: async () => {
    try {
      const response = await fetch(`/api/services/categories/${categoryId}`, {
        method: 'DELETE',
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'فشل حذف الفئة');
      }

      await loadData();
    } catch (e: any) {
      setError(e.message);
    }
      },
    });
  };

  /** Persist full category display order (first id = shown first). */
  const persistCategoryOrder = async (ordered: Category[]) => {
    const optimistic = ordered.map((c, i) => ({ ...c, SortOrder: (i + 1) * 10 }));
    setCategories(optimistic);
    setPositionDrafts({});
    setReorderSaving(true);
    try {
      const res = await fetch('/api/services/categories/reorder', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoryIds: ordered.map((c) => c.CatID) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل حفظ الترتيب');
      if (Array.isArray(data.categories)) {
        setCategories(data.categories);
      }
    } catch (e: any) {
      setError(e.message);
      await loadData();
    } finally {
      setReorderSaving(false);
    }
  };

  const sortedCategories = [...categories].sort(
    (a, b) => (a.SortOrder ?? 0) - (b.SortOrder ?? 0) || a.CatName.localeCompare(b.CatName, 'ar'),
  );

  /** Move category up/down in display order and persist via reorder API. */
  const moveCategory = async (categoryId: number, direction: 'up' | 'down') => {
    const sorted = sortedCategories;
    const index = sorted.findIndex((c) => c.CatID === categoryId);
    if (index < 0) return;
    const swapWith = direction === 'up' ? index - 1 : index + 1;
    if (swapWith < 0 || swapWith >= sorted.length) return;

    const next = [...sorted];
    [next[index], next[swapWith]] = [next[swapWith], next[index]];
    await persistCategoryOrder(next);
  };

  /**
   * Set absolute 1-based display position (1 = first).
   * Clamps to 1..N and moves the category into that slot.
   */
  const setCategoryPosition = async (categoryId: number, rawPosition: string) => {
    const sorted = sortedCategories;
    const fromIndex = sorted.findIndex((c) => c.CatID === categoryId);
    if (fromIndex < 0) return;

    const parsed = parseInt(rawPosition.trim(), 10);
    if (isNaN(parsed)) {
      setPositionDrafts((prev) => {
        const next = { ...prev };
        delete next[categoryId];
        return next;
      });
      return;
    }

    const toIndex = Math.max(0, Math.min(sorted.length - 1, parsed - 1));
    if (toIndex === fromIndex) {
      setPositionDrafts((prev) => {
        const next = { ...prev };
        delete next[categoryId];
        return next;
      });
      return;
    }

    const next = [...sorted];
    const [item] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, item);
    await persistCategoryOrder(next);
  };

  // Statistics
  const totalServices = services.length;
  const activeServices = services.filter(s => !isServiceSoftDeleted(s)).length;
  const totalCategories = categories.length;
  const avgPrice = services.length > 0 
    ? services.reduce((sum, s) => sum + s.SPrice1, 0) / services.length 
    : 0;

  return (
    <div className="min-w-0 p-3 sm:p-6 max-w-7xl mx-auto space-y-6" dir="rtl">
      <ConfirmDialog
        open={!!pendingConfirm}
        title={pendingConfirm?.title ?? ''}
        description={pendingConfirm?.description}
        confirmLabel={pendingConfirm?.confirmLabel}
        destructive={pendingConfirm?.destructive}
        reasonLabel={pendingConfirm?.reasonLabel}
        confirming={confirmingAction}
        onCancel={() => { pendingConfirm?.onCancel?.(); setPendingConfirm(null); }}
        onConfirm={(reason) => {
          if (!pendingConfirm || confirmingAction) return;
          const action = pendingConfirm;
          setConfirmingAction(true);
          void (async () => {
            try { await action.run(reason); }
            finally {
              setConfirmingAction(false);
              setPendingConfirm((cur) => (cur === action ? null : cur));
            }
          })();
        }}
      />
      {/* Barber Duration Modal */}
      <Dialog open={barberDurModal} onOpenChange={setBarberDurModal}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl flex items-center gap-2">
              <Users className="w-5 h-5 text-warning" />
              مدة الخدمة حسب الصنايعي — {barberDurService?.ProName}
            </DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground -mt-2">
            مدة الصنايعي تؤثر على المواعيد المتاحة في الحجز الإلكتروني. اترك الحقل فارغًا لاستخدام مدة الخدمة الافتراضية.
          </p>
          {barberDurLoading ? (
            <div className="py-10 text-center text-muted-foreground">
              <Loader2 className="w-6 h-6 mx-auto animate-spin mb-2" />
              <p className="text-sm">جاري التحميل...</p>
            </div>
          ) : (
            <div className="max-h-96 overflow-y-auto">
              {/* Mobile cards (<md): same inputs/state as the table below. */}
              <div className="space-y-3 md:hidden">
                {barberDurItems.map((b, i) => {
                  const pendingNum = b.pendingValue === '' ? null : parseInt(b.pendingValue);
                  const effective = pendingNum !== null && !isNaN(pendingNum)
                    ? pendingNum
                    : b.effectiveDurationMinutes;
                  const src = pendingNum !== null && !isNaN(pendingNum) ? 'مخصصة' :
                    b.durationSource === 'EMP_SERVICE_OVERRIDE' ? 'مخصصة' :
                    b.durationSource === 'SERVICE_DEFAULT' ? 'الافتراضية' : 'النظام';
                  return (
                    <div key={b.empId} className="space-y-2 rounded-xl border border-border bg-card p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 break-words font-medium text-foreground">{b.empName}</span>
                        <Badge
                          variant={src === 'مخصصة' ? 'default' : 'secondary'}
                          className={`shrink-0 text-xs ${src === 'مخصصة' ? 'bg-warning-soft text-warning border-warning/30' : 'bg-muted text-muted-foreground'}`}
                        >
                          {src}
                        </Badge>
                      </div>
                      <label htmlFor={`barber-duration-${b.empId}`} className="block text-[11px] text-muted-foreground">
                        مدة مخصصة (دقيقة)
                      </label>
                      <div className="flex items-center gap-2">
                        <Input
                          id={`barber-duration-${b.empId}`}
                          type="number"
                          inputMode="numeric"
                          dir="ltr"
                          min={5} max={240}
                          placeholder="—"
                          value={b.pendingValue}
                          onChange={e => {
                            const updated = [...barberDurItems];
                            updated[i] = { ...updated[i], pendingValue: e.target.value };
                            setBarberDurItems(updated);
                          }}
                          className="min-h-11 min-w-0 flex-1 bg-muted border-border text-center text-base text-foreground"
                        />
                        <span className="shrink-0 text-xs text-muted-foreground">دقيقة</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        المدة الفعلية: <bdi className="text-sm text-foreground">{effective} دقيقة</bdi>
                      </p>
                    </div>
                  );
                })}
              </div>
              <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow className="border-border">
                    <TableHead className="text-right text-muted-foreground">الصنايعي</TableHead>
                    <TableHead className="text-right text-muted-foreground">مدة مخصصة</TableHead>
                    <TableHead className="text-right text-muted-foreground">المدة الفعلية</TableHead>
                    <TableHead className="text-right text-muted-foreground">المصدر</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {barberDurItems.map((b, i) => {
                    const pendingNum = b.pendingValue === '' ? null : parseInt(b.pendingValue);
                    const effective = pendingNum !== null && !isNaN(pendingNum)
                      ? pendingNum
                      : b.effectiveDurationMinutes;
                    const src = pendingNum !== null && !isNaN(pendingNum) ? 'مخصصة' :
                      b.durationSource === 'EMP_SERVICE_OVERRIDE' ? 'مخصصة' :
                      b.durationSource === 'SERVICE_DEFAULT' ? 'الافتراضية' : 'النظام';
                    return (
                      <TableRow key={b.empId} className="border-border">
                        <TableCell className="text-foreground font-medium">{b.empName}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Input
                              type="number" inputMode="decimal"
                              min={5} max={240}
                              placeholder="—"
                              value={b.pendingValue}
                              onChange={e => {
                                const updated = [...barberDurItems];
                                updated[i] = { ...updated[i], pendingValue: e.target.value };
                                setBarberDurItems(updated);
                              }}
                              className="w-20 bg-muted border-border text-foreground text-center h-8"
                            />
                            <span className="text-xs text-muted-foreground">دقيقة</span>
                          </div>
                        </TableCell>
                        <TableCell className="text-foreground text-sm">{effective} دقيقة</TableCell>
                        <TableCell>
                          <Badge
                            variant={src === 'مخصصة' ? 'default' : 'secondary'}
                            className={`text-xs ${src === 'مخصصة' ? 'bg-warning-soft text-warning border-warning/30' : 'bg-muted text-muted-foreground'}`}
                          >
                            {src}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              </div>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            مدة الخدمة الافتراضية تُستخدم إذا لم يتم تحديد مدة خاصة للصنايعي.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setBarberDurModal(false)} className="border-border hover:bg-surface-muted">إلغاء</Button>
            <Button onClick={saveBarberDurations} disabled={barberDurSaving} className="bg-primary hover:bg-primary/85 text-primary-foreground">
              {barberDurSaving ? <><Loader2 className="w-4 h-4 ml-2 animate-spin" />جاري الحفظ...</> : 'حفظ مدد الصنايعية'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <PageHeader
        title="إدارة الخدمات والفئات"
        description="إدارة خدمات الصالون وتصنيفاتها — إضافة وتعديل وحذف الخدمات والفئات"
      >
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="gap-2 border-border hover:bg-surface-muted"
            onClick={() => openCategoryModal()}
          >
            <FolderPlus className="w-4 h-4" />
            فئة جديدة
          </Button>
          <Button
            className="gap-2 bg-primary hover:bg-primary/85 text-primary-foreground"
            onClick={() => openServiceModal()}
          >
            <Plus className="w-4 h-4" />
            خدمة جديدة
          </Button>
        </div>
      </PageHeader>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <KpiCard title="إجمالي الخدمات" value={totalServices} icon={<Scissors className="w-5 h-5" />} variant="default" />
        <KpiCard title="خدمات نشطة" value={activeServices} icon={<Scissors className="w-5 h-5" />} variant="primary" />
        <KpiCard title="إجمالي الفئات" value={totalCategories} icon={<FolderOpen className="w-5 h-5" />} variant="success" />
        <KpiCard title="متوسط السعر" value={`${avgPrice.toFixed(0)} جنيه`} icon={<Settings className="w-5 h-5" />} variant="warning" />
      </div>

      {/* Error Display */}
      {error && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-destructive/30 bg-destructive-soft">
          <span className="text-sm text-destructive">{error}</span>
          <button onClick={() => setError('')} aria-label="إغلاق" className="grid min-h-11 min-w-11 shrink-0 place-items-center text-destructive hover:text-destructive md:min-h-0 md:min-w-0">
            ×
          </button>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-4 items-center">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute right-3 top-1/2 transform -translate-y-1/2 text-muted-foreground w-4 h-4" />
          <Input
            placeholder="البحث عن خدمة..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="min-h-11 pr-10 bg-muted border-border text-base text-foreground placeholder:text-muted-foreground md:min-h-0 md:text-sm"
          />
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <label className="text-sm text-muted-foreground">الفئة:</label>
          {isClient ? (
            <Select value={selectedCategory} onValueChange={setSelectedCategory}>
              <SelectTrigger className="min-h-11 w-48 bg-muted border-border text-foreground md:min-h-0">
                <SelectValue placeholder="جميع الفئات" />
              </SelectTrigger>
              <SelectContent className="bg-muted border-border">
                <SelectItem value="all" className="text-foreground">جميع الفئات</SelectItem>
                {categories.map(cat => (
                  <SelectItem key={cat.CatID} value={cat.CatID.toString()} className="text-foreground">
                    {cat.CatName} ({cat.ServiceCount})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="w-48 h-10 bg-muted border-border text-foreground flex items-center px-3 rounded">
              جميع الفئات
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setShowDeleted((v) => !v)}
            className={`min-h-11 gap-1.5 border-border md:min-h-0 ${
              showDeleted
                ? 'bg-muted text-foreground border-border'
                : 'bg-muted text-muted-foreground hover:text-foreground'
            }`}
          >
            {showDeleted ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {showDeleted
              ? 'إخفاء المحذوف'
              : deletedCount > 0
                ? `إظهار المحذوف (${deletedCount})`
                : 'إظهار المحذوف'}
          </Button>
        </div>
      </div>

      {/* Services Table */}
      <div className="rounded-xl border border-border overflow-hidden">
        <div className="px-4 py-3 border-b border-border bg-card">
          <h3 className="text-sm font-semibold text-foreground">قائمة الخدمات</h3>
        </div>

        {loading && services.length === 0 ? (
          <AdminTableSkeleton rows={7} label="جاري تحميل الخدمات…" />
        ) : filteredServices.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground">
            <Scissors className="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p className="text-sm">
              {searchTerm || selectedCategory ? 'لا توجد خدمات مطابقة للبحث' : 'لا توجد خدمات بعد'}
            </p>
          </div>
        ) : (
          <>
          {/* Mobile cards (<md): same data/actions as the 10-column table below. */}
          <div className="space-y-3 p-3 md:hidden">
            {filteredServices.map((service) => {
              const q = serviceDataQuality(service);
              const durationValue = durationEdits[service.ProID] ?? (service.DurationMinutes !== null && service.DurationMinutes !== undefined ? String(service.DurationMinutes) : '');
              const durationDirty = durationEdits[service.ProID] !== undefined && durationEdits[service.ProID] !== String(service.DurationMinutes ?? '');
              const parsedDuration = durationValue.trim() === '' ? null : parseInt(durationValue);
              const durationInvalid = durationDirty && parsedDuration !== null && (isNaN(parsedDuration) || parsedDuration < 5 || parsedDuration > 240);
              const deleted = isServiceSoftDeleted(service);
              return (
                <article key={service.ProID} className="space-y-3 rounded-xl border border-border bg-card p-3">
                  <div className="flex items-start gap-3">
                    {service.ImageUrl ? (
                      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-md border border-border bg-muted">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img loading="lazy" decoding="async" src={service.ImageUrl} alt={service.ProName} className="h-full w-full object-cover" />
                      </div>
                    ) : (
                      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md border border-dashed border-border bg-muted">
                        <ImageIcon className="h-5 w-5 text-muted-foreground" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <h4 className="break-words font-medium text-foreground">{service.ProName}</h4>
                      {service.ProNameAr && (
                        <div className="mt-0.5 break-words text-sm text-muted-foreground">{service.ProNameAr}</div>
                      )}
                      <div className="mt-1 font-mono text-xs text-muted-foreground">
                        #<bdi>{service.ProID}</bdi>
                      </div>
                    </div>
                    <Badge variant={deleted ? 'destructive' : 'default'} className="shrink-0 text-xs">
                      {deleted ? 'محذوفة' : 'نشطة'}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {q.isProduct ? (
                      <Badge variant="outline" className="text-[10px] border-info/30 text-info">منتج</Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10px] border-border text-foreground">خدمة</Badge>
                    )}
                    {q.missingDuration && (
                      <Badge variant="outline" className="text-[10px] border-warning/30 text-warning">بلا مدة</Badge>
                    )}
                    {q.invalidPrice && (
                      <Badge variant="outline" className="text-[10px] border-destructive/30 text-destructive">سعر غير صالح</Badge>
                    )}
                    <Badge
                      variant="outline"
                      className={q.publicBookable
                        ? 'text-[10px] border-success/30 text-success'
                        : 'text-[10px] border-border text-muted-foreground'}
                    >
                      {q.publicBookable ? 'حجز عام' : 'غير عام'}
                    </Badge>
                  </div>

                  <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                    <MobileField label="الفئة">
                      <CategoryBadge name={service.CatName} size="sm" />
                    </MobileField>
                    <MobileField label="المبيعات">
                      <bdi>{service.SalesCount}</bdi>
                    </MobileField>
                    <MobileField label="السعر">
                      <bdi>{service.SPrice1} جنيه</bdi>
                    </MobileField>
                    <MobileField label="العمولة">
                      <bdi>{service.Bonus} جنيه</bdi>
                    </MobileField>
                  </dl>

                  {/* Inline duration edit — same state/save as the desktop cell. */}
                  <div>
                    <label htmlFor={`service-duration-${service.ProID}`} className="text-[11px] text-muted-foreground">
                      مدة الخدمة (دقيقة)
                    </label>
                    <div className="mt-1 flex items-stretch gap-2">
                      <Input
                        id={`service-duration-${service.ProID}`}
                        type="number"
                        inputMode="numeric"
                        dir="ltr"
                        min={5} max={240}
                        placeholder="افتراضي"
                        value={durationValue}
                        onChange={e => setDurationEdits(prev => ({ ...prev, [service.ProID]: e.target.value }))}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && durationDirty && !durationInvalid) {
                            e.preventDefault();
                            void saveDurationMinutes(service);
                          }
                        }}
                        aria-invalid={durationInvalid || undefined}
                        className="min-h-11 min-w-0 flex-1 bg-muted border-border text-center text-base text-foreground"
                      />
                      {durationDirty && (
                        <>
                          <Button
                            type="button"
                            onClick={() => void saveDurationMinutes(service)}
                            disabled={!!durationSaving[service.ProID] || durationInvalid}
                            className="min-h-11 shrink-0 gap-1.5 px-4"
                          >
                            {durationSaving[service.ProID]
                              ? <Loader2 className="h-4 w-4 animate-spin" />
                              : <CheckCircle2 className="h-4 w-4" />}
                            حفظ المدة
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            aria-label="إلغاء تعديل المدة"
                            title="إلغاء تعديل المدة"
                            disabled={!!durationSaving[service.ProID]}
                            onClick={() => setDurationEdits(prev => { const n = { ...prev }; delete n[service.ProID]; return n; })}
                            className="min-h-11 min-w-11 shrink-0 border-border p-0"
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </>
                      )}
                    </div>
                    <p className={`mt-1 text-xs ${durationInvalid ? 'text-destructive' : 'text-muted-foreground'}`}>
                      {durationInvalid
                        ? 'مدة الخدمة يجب أن تكون بين 5 و 240 دقيقة'
                        : 'اتركها فارغة لاستخدام المدة الافتراضية (5–240 دقيقة).'}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => openServiceModal(service)}
                      className="min-h-11 gap-1.5 border-border"
                    >
                      <Edit2 className="h-4 w-4" />
                      تعديل
                    </Button>
                    {deleted ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => openRestoreConfirm(service)}
                        className="min-h-11 gap-1.5 border-border text-success hover:bg-success/20"
                      >
                        <RotateCcw className="h-4 w-4" />
                        استعادة
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => deleteService(service.ProID)}
                        className="min-h-11 gap-1.5 border-border text-destructive hover:bg-destructive/20"
                      >
                        <Trash2 className="h-4 w-4" />
                        حذف
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => openBarberDurModal(service)}
                      className="col-span-2 min-h-11 gap-1.5 border-border text-warning hover:bg-warning/20"
                    >
                      <Clock className="h-4 w-4" />
                      تخصيص مدة الصنايعية
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>

          <div className="hidden md:block">
          <Table>
            <TableHeader>
              <TableRow className="border-border">
                <TableHead className="text-right text-muted-foreground">#</TableHead>
                <TableHead className="text-right text-muted-foreground">الخدمة</TableHead>
                <TableHead className="text-right text-muted-foreground w-14">صورة</TableHead>
                <TableHead className="text-right text-muted-foreground">الفئة</TableHead>
                <TableHead className="text-right text-muted-foreground">السعر</TableHead>
                <TableHead className="text-right text-muted-foreground">العمولة</TableHead>
                <TableHead className="text-right text-muted-foreground">مدة الخدمة</TableHead>
                <TableHead className="text-right text-muted-foreground">المبيعات</TableHead>
                <TableHead className="text-right text-muted-foreground">الحالة</TableHead>
                <TableHead className="text-right text-muted-foreground">إجراءات</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredServices.map((service) => (
                <TableRow key={service.ProID} className="border-border hover:bg-surface-muted">
                  <TableCell className="text-muted-foreground font-mono text-xs">{service.ProID}</TableCell>
                  <TableCell>
                    <div>
                      <span className="font-medium text-foreground">{service.ProName}</span>
                      {service.ProNameAr && (
                        <div className="text-sm text-muted-foreground mt-1">{service.ProNameAr}</div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {service.ImageUrl ? (
                      <div className="h-10 w-10 rounded-md overflow-hidden border border-border bg-muted">
                        <img loading="lazy" decoding="async"
                          src={service.ImageUrl}
                          alt={service.ProName}
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ) : (
                      <div className="h-10 w-10 rounded-md border border-dashed border-border bg-muted flex items-center justify-center">
                        <ImageIcon className="w-4 h-4 text-muted-foreground" />
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <CategoryBadge name={service.CatName} size="sm" />
                  </TableCell>
                  <TableCell className="text-foreground"><bdi>{service.SPrice1} جنيه</bdi></TableCell>
                  <TableCell className="text-foreground"><bdi>{service.Bonus} جنيه</bdi></TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="number" inputMode="decimal"
                        min={5} max={240}
                        placeholder="افتراضي"
                        value={durationEdits[service.ProID] ?? (service.DurationMinutes !== null && service.DurationMinutes !== undefined ? String(service.DurationMinutes) : '')}
                        onChange={e => setDurationEdits(prev => ({ ...prev, [service.ProID]: e.target.value }))}
                        className="h-11 w-24 text-base sm:h-7 sm:w-20 sm:text-xs bg-muted border-border text-foreground text-center"
                      />
                      <span className="text-xs text-muted-foreground">د</span>
                      {durationEdits[service.ProID] !== undefined && durationEdits[service.ProID] !== String(service.DurationMinutes ?? '') && (
                        <button
                          onClick={() => saveDurationMinutes(service)}
                          disabled={!!durationSaving[service.ProID]}
                          className="grid min-h-11 min-w-11 place-items-center text-base text-warning hover:text-warning disabled:opacity-50 sm:min-h-0 sm:min-w-0 sm:text-xs"
                        >
                          {durationSaving[service.ProID] ? <Loader2 className="w-3 h-3 animate-spin" /> : '✓'}
                        </button>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-foreground"><bdi>{service.SalesCount}</bdi></TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1 items-center">
                      <Badge 
                        variant={isServiceSoftDeleted(service) ? "destructive" : "default"}
                        className="text-xs"
                      >
                        {isServiceSoftDeleted(service) ? "محذوفة" : "نشطة"}
                      </Badge>
                      {(() => {
                        const q = serviceDataQuality(service);
                        return (
                          <>
                            {q.isProduct ? (
                              <Badge variant="outline" className="text-[10px] border-info/30 text-info">
                                منتج
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-[10px] border-border text-foreground">
                                خدمة
                              </Badge>
                            )}
                            {q.missingDuration && (
                              <Badge variant="outline" className="text-[10px] border-warning/30 text-warning">
                                بلا مدة
                              </Badge>
                            )}
                            {q.invalidPrice && (
                              <Badge variant="outline" className="text-[10px] border-destructive/30 text-destructive">
                                سعر غير صالح
                              </Badge>
                            )}
                            <Badge
                              variant="outline"
                              className={
                                q.publicBookable
                                  ? 'text-[10px] border-success/30 text-success'
                                  : 'text-[10px] border-border text-muted-foreground'
                              }
                            >
                              {q.publicBookable ? 'حجز عام' : 'غير عام'}
                            </Badge>
                          </>
                        );
                      })()}
                    </div>
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm" aria-label={`إجراءات خدمة ${service.ProName}`} className="min-h-11 min-w-11 p-0 md:h-8 md:w-8 md:min-h-0 md:min-w-0">
                          <MoreVertical className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="bg-muted border-border">
                        <DropdownMenuItem
                          onClick={() => openServiceModal(service)}
                          className="text-foreground hover:bg-surface-muted"
                        >
                          <Edit2 className="w-4 h-4 ml-2" />
                          تعديل
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => openBarberDurModal(service)}
                          className="text-warning hover:bg-warning/20"
                        >
                          <Clock className="w-4 h-4 ml-2" />
                          تخصيص مدة الصنايعية
                        </DropdownMenuItem>
                        {isServiceSoftDeleted(service) ? (
                          <DropdownMenuItem
                            onClick={() => openRestoreConfirm(service)}
                            className="text-success hover:bg-success/20"
                          >
                            <RotateCcw className="w-4 h-4 ml-2" />
                            استعادة
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem
                            onClick={() => deleteService(service.ProID)}
                            className="text-destructive hover:bg-destructive/20"
                          >
                            <Trash2 className="w-4 h-4 ml-2" />
                            حذف
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
          </>
        )}
      </div>

      {/* Categories Section */}
      <div className="rounded-xl border border-border overflow-hidden">
        <div className="px-4 py-3 border-b border-border bg-card flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">الفئات وترتيب العرض</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              الأسهم أو رقم الظهور (1 = أول فئة). اكتب الرقم ثم Enter أو اخرج من الحقل
              {reorderSaving ? ' — جاري الحفظ...' : ''}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 gap-2 border-border hover:bg-surface-muted shrink-0 md:min-h-0"
            onClick={() => openCategoryModal()}
          >
            <FolderPlus className="w-4 h-4" />
            إضافة فئة
          </Button>
        </div>

        {categories.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground">
            <FolderOpen className="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p className="text-sm">لا توجد فئات بعد</p>
          </div>
        ) : (
          <div className="space-y-2 p-4">
            {sortedCategories.map((category, index, sorted) => {
              const theme = getCategoryTheme(category.CatName, category.CatID);
              const isFirst = index === 0;
              const isLast = index === sorted.length - 1;
              const positionValue =
                positionDrafts[category.CatID] !== undefined
                  ? positionDrafts[category.CatID]
                  : String(index + 1);
              return (
                <div
                  key={category.CatID}
                  className="rounded-xl p-3 transition-all duration-200"
                  style={theme.cardStyle}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex flex-col gap-0.5 shrink-0">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isFirst || reorderSaving}
                          onClick={() => moveCategory(category.CatID, 'up')}
                          className="min-h-11 min-w-11 p-0 text-foreground hover:bg-surface-muted disabled:opacity-30 md:min-h-7 md:min-w-7"
                          title="تحريك لأعلى (يعرض أولاً)"
                        >
                          <ChevronUp className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isLast || reorderSaving}
                          onClick={() => moveCategory(category.CatID, 'down')}
                          className="min-h-11 min-w-11 p-0 text-foreground hover:bg-surface-muted disabled:opacity-30 md:min-h-7 md:min-w-7"
                          title="تحريك لأسفل"
                        >
                          <ChevronDown className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="flex flex-col items-center gap-0.5 shrink-0">
                        <span className="text-[10px] text-muted-foreground">ترتيب</span>
                        <Input
                          type="number" inputMode="decimal"
                          min={1}
                          max={sorted.length}
                          disabled={reorderSaving}
                          value={positionValue}
                          onChange={(e) =>
                            setPositionDrafts((prev) => ({
                              ...prev,
                              [category.CatID]: e.target.value,
                            }))
                          }
                          onBlur={() => setCategoryPosition(category.CatID, positionValue)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.currentTarget.blur();
                            }
                          }}
                          className="min-h-11 w-16 text-center bg-muted border-border text-foreground text-base font-mono px-1 md:min-h-8 md:w-14 md:text-sm"
                          title={`اكتب رقم من 1 إلى ${sorted.length}`}
                          aria-label={`ترتيب ظهور ${category.CatName}`}
                        />
                      </div>
                      <div style={{ width: 4, alignSelf: 'stretch', borderRadius: '9999px', ...theme.dotStyle }} />
                      <div
                        style={{ width: 40, height: 40, borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, flexShrink: 0, ...theme.iconStyle }}
                      >
                        {theme.emoji}
                      </div>
                      <div className="min-w-0">
                        <h4 style={{ fontWeight: 700, fontSize: 14, color: theme.color }}>{category.CatName}</h4>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          <span style={{ fontWeight: 600, color: theme.color }}>{category.ServiceCount}</span>
                          {' '}خدمة
                          <span className="text-muted-foreground mx-1">·</span>
                          موضع {index + 1} من {sorted.length}
                        </p>
                      </div>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm" aria-label={`إجراءات تصنيف ${category.CatName}`} className="min-h-11 min-w-11 p-0 opacity-50 hover:opacity-100 shrink-0 md:min-h-8 md:min-w-8">
                          <MoreVertical className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="bg-muted border-border">
                        <DropdownMenuItem
                          onClick={() => openCategoryModal(category)}
                          className="text-foreground hover:bg-surface-muted"
                        >
                          <Edit2 className="w-4 h-4 ml-2" />
                          تعديل
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => deleteCategory(category.CatID)}
                          className="text-destructive hover:bg-destructive/20"
                        >
                          <Trash2 className="w-4 h-4 ml-2" />
                          حذف
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Service Modal */}
      <Dialog open={serviceModalOpen} onOpenChange={setServiceModalOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl">
              {editingService ? 'تعديل الخدمة' : 'خدمة جديدة'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="serviceName">اسم الخدمة *</Label>
              <Input
                id="serviceName"
                value={serviceFormData.ProName}
                onChange={(e) => setServiceFormData({...serviceFormData, ProName: e.target.value})}
                className="bg-muted border-border text-foreground"
                placeholder="أدخل اسم الخدمة"
              />
            </div>
            <div>
              <Label htmlFor="serviceNameAr">اسم الخدمة بالعربي</Label>
              <Input
                id="serviceNameAr"
                value={serviceFormData.ProNameAr}
                onChange={(e) => setServiceFormData({...serviceFormData, ProNameAr: e.target.value})}
                className="bg-muted border-border text-foreground"
                placeholder="أدخل اسم الخدمة بالعربي"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="price">السعر *</Label>
                <Input
                  id="price"
                  type="number" inputMode="decimal"
                  value={serviceFormData.SPrice1}
                  onChange={(e) => setServiceFormData({...serviceFormData, SPrice1: parseFloat(e.target.value) || 0})}
                  className="bg-muted border-border text-foreground"
                  placeholder="0"
                />
              </div>
              <div>
                <Label htmlFor="bonus">العمولة</Label>
                <Input
                  id="bonus"
                  type="number" inputMode="decimal"
                  value={serviceFormData.Bonus}
                  onChange={(e) => setServiceFormData({...serviceFormData, Bonus: parseFloat(e.target.value) || 0})}
                  className="bg-muted border-border text-foreground"
                  placeholder="0"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="catalogItemKind">نوع الصنف *</Label>
              <select id="catalogItemKind" className="w-full h-10 rounded border bg-muted text-foreground px-3"
                value={serviceFormData.ProType}
                disabled={Boolean(editingService && (canonicalCatalogKind(editingService.ProType) || canonicalCatalogKind(editingService.CatType)))}
                onChange={(event) => setServiceFormData({...serviceFormData, ProType: canonicalCatalogKind(event.target.value) ?? ''})}>
                <option value="">اختر نوع الصنف</option>
                <option value="serv">خدمة</option>
                <option value="pro">منتج</option>
              </select>
            </div>
            <div>
              <Label htmlFor="category">الفئة</Label>
              {isClient ? (
                <Select 
                  value={serviceFormData.CatID?.toString() || 'none'} 
                  onValueChange={(value) => setServiceFormData({...serviceFormData, CatID: value === 'none' ? null : parseInt(value)})}
                >
                  <SelectTrigger className="bg-muted border-border text-foreground">
                    <SelectValue placeholder="اختر الفئة" />
                  </SelectTrigger>
                  <SelectContent className="bg-muted border-border">
                    <SelectItem value="none" className="text-foreground">بدون فئة</SelectItem>
                    {categories.map(cat => (
                      <SelectItem key={cat.CatID} value={cat.CatID.toString()} className="text-foreground">
                        {cat.CatName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <div className="w-full h-10 bg-muted border-border text-foreground flex items-center px-3 rounded">
                  اختر الفئة
                </div>
              )}
            </div>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="imageUrl" className="flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-warning" />
                  صورة الخدمة
                </Label>
                {serviceFormData.ImageUrl.trim() && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setServiceFormData({ ...serviceFormData, ImageUrl: '' })}
                    className="min-h-11 px-2 text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/20 md:min-h-7"
                  >
                    <X className="w-3.5 h-3.5 ml-1" />
                    مسح الصورة
                  </Button>
                )}
              </div>
              <Input
                id="imageUrl"
                value={serviceFormData.ImageUrl}
                onChange={(e) => setServiceFormData({ ...serviceFormData, ImageUrl: e.target.value })}
                className="bg-muted border-border text-foreground font-mono text-xs"
                placeholder="https://res.cloudinary.com/... أو /services/haircut.jpg"
                dir="ltr"
              />

              <div className="flex flex-wrap items-center gap-2">
                <Label
                  htmlFor="serviceImageFile"
                  className={`inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 py-2 text-xs cursor-pointer hover:bg-surface-muted md:min-h-0 ${
                    uploadingServiceImage || serviceSaving ? 'opacity-60 pointer-events-none' : ''
                  }`}
                >
                  {uploadingServiceImage ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ImageIcon className="w-3.5 h-3.5 text-warning" />
                  )}
                  {uploadingServiceImage ? 'جاري الرفع على Cloudinary...' : 'رفع صورة من الجهاز'}
                </Label>
                <input
                  id="serviceImageFile"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="sr-only"
                  disabled={uploadingServiceImage || serviceSaving}
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    e.target.value = '';
                    void handleServiceImageUpload(file);
                  }}
                />
                <span className="text-[11px] text-muted-foreground">JPG / PNG / WebP — حتى 5MB</span>
              </div>
              {serviceImageUploadError && (
                <p className="text-xs text-destructive">{serviceImageUploadError}</p>
              )}
              <p className="text-xs text-muted-foreground leading-relaxed">
                ارفع صورة من الجهاز (Cloudinary) أو الصق رابط https — أو اختر من صور المشروع أدناه.
                بعد الحفظ تظهر في API الحجز العام.
              </p>

              {serviceFormData.ImageUrl.trim() ? (
                <div className="rounded-lg border border-border overflow-hidden bg-muted">
                  <div className="px-3 py-2 border-b border-border text-xs text-muted-foreground">معاينة الصورة</div>
                  <div className="relative h-36 bg-card">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img loading="lazy" decoding="async"
                      src={serviceFormData.ImageUrl.trim()}
                      alt="معاينة صورة الخدمة"
                      className="h-full w-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.opacity = '0.25';
                      }}
                    />
                  </div>
                  <div className="px-3 py-2 text-xs text-muted-foreground font-mono truncate" dir="ltr">
                    {serviceFormData.ImageUrl.trim()}
                  </div>
                </div>
              ) : (
                <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-border bg-muted text-muted-foreground">
                  <div className="flex flex-col items-center gap-1 text-xs">
                    <ImageIcon className="w-5 h-5 opacity-50" />
                    <span>لا توجد صورة محددة</span>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">اختيار سريع من الصور المتاحة (محلي)</Label>
                <div className="grid grid-cols-4 gap-2">
                  {SERVICE_IMAGE_PRESETS.map((preset) => {
                    const isSelected = serviceFormData.ImageUrl.trim() === preset.path;
                    return (
                      <button
                        key={preset.path}
                        type="button"
                        title={preset.label}
                        onClick={() => setServiceFormData({ ...serviceFormData, ImageUrl: preset.path })}
                        className={`group relative overflow-hidden rounded-lg border transition-all ${
                          isSelected
                            ? 'border-warning/30 ring-1 ring-warning/50'
                            : 'border-border hover:border-border'
                        }`}
                      >
                        <div className="aspect-4/3 bg-muted">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img loading="lazy" decoding="async"
                            src={preset.path}
                            alt={preset.label}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <div className="absolute inset-x-0 bottom-0 bg-black/70 px-1 py-0.5 text-[9px] text-white truncate">
                          {preset.label}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Execution steps */}
            <div className="space-y-3 border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ListOrdered className="w-4 h-4 text-warning" />
                  <Label className="text-base">خطوات التنفيذ</Label>
                  <Badge variant="outline" className="text-[10px] border-border text-foreground">
                    {executionSteps.length} مرحلة
                  </Badge>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={executionSteps.length === 0 || stepsLoading}
                    onClick={() => setStepsPreviewOpen(true)}
                    className="min-h-11 px-2 text-xs text-foreground hover:text-foreground hover:bg-surface-muted md:min-h-8"
                  >
                    <Eye className="w-3.5 h-3.5 ml-1" />
                    استعراض
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={stepsLoading || serviceSaving}
                    onClick={() => setExecutionSteps((prev) => [...prev, emptyExecutionStep()])}
                    className="min-h-11 border-border text-xs hover:bg-surface-muted md:min-h-8"
                  >
                    <Plus className="w-3.5 h-3.5 ml-1" />
                    إضافة مرحلة
                  </Button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                عرّف مراحل تنفيذ الخدمة بالتفصيل (عنوان + وصف) لاستعراضها داخلياً من الأدمن.
              </p>

              {stepsLoading ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground py-4 justify-center">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  جاري تحميل الخطوات...
                </div>
              ) : executionSteps.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border bg-muted px-4 py-6 text-center text-xs text-muted-foreground">
                  لا توجد مراحل بعد — أضف مرحلة لبدء توثيق خطوات التنفيذ
                </div>
              ) : (
                <div className="space-y-3">
                  {executionSteps.map((step, index) => (
                    <div
                      key={step.key}
                      className="rounded-lg border border-border bg-background p-3 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-warning">
                          المرحلة {index + 1}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={index === 0}
                            onClick={() => moveExecutionStep(index, -1)}
                            className="min-h-11 min-w-11 p-0 text-muted-foreground hover:text-foreground md:min-h-7 md:min-w-7"
                            title="تحريك لأعلى"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={index === executionSteps.length - 1}
                            onClick={() => moveExecutionStep(index, 1)}
                            className="min-h-11 min-w-11 p-0 text-muted-foreground hover:text-foreground md:min-h-7 md:min-w-7"
                            title="تحريك لأسفل"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => removeExecutionStep(step.key)}
                            className="min-h-11 min-w-11 p-0 text-destructive hover:text-destructive hover:bg-destructive/20 md:min-h-7 md:min-w-7"
                            title="حذف المرحلة"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <Label className="text-[11px] text-muted-foreground">العنوان (عربي)</Label>
                          <Input
                            value={step.TitleAr}
                            onChange={(e) => updateExecutionStep(step.key, { TitleAr: e.target.value })}
                            className="min-h-11 bg-muted border-border text-foreground text-base md:min-h-8 md:text-sm"
                            placeholder="مثال: غسيل الشعر"
                          />
                        </div>
                        <div>
                          <Label className="text-[11px] text-muted-foreground">Title (EN)</Label>
                          <Input
                            value={step.TitleEn}
                            onChange={(e) => updateExecutionStep(step.key, { TitleEn: e.target.value })}
                            className="min-h-11 bg-muted border-border text-foreground text-base md:min-h-8 md:text-sm"
                            placeholder="e.g. Hair wash"
                            dir="ltr"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <Label className="text-[11px] text-muted-foreground">التفصيل (عربي)</Label>
                          <Textarea
                            value={step.DetailAr}
                            onChange={(e) => updateExecutionStep(step.key, { DetailAr: e.target.value })}
                            className="bg-muted border-border text-foreground text-sm min-h-18"
                            placeholder="وصف تفصيلي لكيفية تنفيذ هذه المرحلة..."
                          />
                        </div>
                        <div>
                          <Label className="text-[11px] text-muted-foreground">Detail (EN)</Label>
                          <Textarea
                            value={step.DetailEn}
                            onChange={(e) => updateExecutionStep(step.key, { DetailEn: e.target.value })}
                            className="bg-muted border-border text-foreground text-sm min-h-18"
                            placeholder="Detailed description of this stage..."
                            dir="ltr"
                          />
                        </div>
                      </div>
                      <div className="max-w-40">
                        <Label className="text-[11px] text-muted-foreground flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          مدة تقديرية (د)
                        </Label>
                        <Input
                          type="number" inputMode="decimal"
                          min={1}
                          max={1440}
                          value={step.DurationMinutes}
                          onChange={(e) =>
                            updateExecutionStep(step.key, { DurationMinutes: e.target.value })
                          }
                          className="min-h-11 bg-muted border-border text-foreground text-base md:min-h-8 md:text-sm"
                          placeholder="اختياري"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Switch
                id="active"
                checked={serviceFormData.isActive}
                onCheckedChange={(checked) => setServiceFormData({...serviceFormData, isActive: checked})}
              />
              <Label htmlFor="active">خدمة نشطة</Label>
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-6">
            <Button
              variant="outline"
              onClick={() => setServiceModalOpen(false)}
              className="border-border hover:bg-surface-muted"
            >
              إلغاء
            </Button>
            <Button
              onClick={saveService}
              disabled={serviceSaving || stepsLoading}
              className="bg-primary hover:bg-primary/85 text-primary-foreground"
            >
              {serviceSaving ? (
                <>
                  <Loader2 className="w-4 h-4 ml-2 animate-spin" />
                  جاري الحفظ...
                </>
              ) : (
                editingService ? 'تحديث' : 'إضافة'
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Execution steps preview */}
      <Dialog open={stepsPreviewOpen} onOpenChange={setStepsPreviewOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl flex items-center gap-2">
              <ListOrdered className="w-5 h-5 text-warning" />
              استعراض خطوات التنفيذ
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {serviceFormData.ProNameAr?.trim() || serviceFormData.ProName || 'الخدمة'}
            <span className="text-muted-foreground mx-1.5">·</span>
            {executionSteps.length} مرحلة
          </p>
          {executionSteps.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">لا توجد مراحل للعرض</p>
          ) : (
            <ol className="relative space-y-0 border-r border-border mr-3 pr-5">
              {executionSteps.map((step, index) => {
                const title = step.TitleAr.trim() || step.TitleEn.trim() || `المرحلة ${index + 1}`;
                const detail = step.DetailAr.trim() || step.DetailEn.trim();
                return (
                  <li key={step.key} className="relative pb-6 last:pb-0">
                    <span className="absolute -right-[1.4rem] top-0 flex h-6 w-6 items-center justify-center rounded-full bg-warning text-[11px] font-bold text-warning-foreground ring-4 ring-card">
                      {index + 1}
                    </span>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="font-semibold text-foreground text-sm">{title}</h4>
                        {step.DurationMinutes.trim() && (
                          <Badge variant="outline" className="text-[10px] border-border text-muted-foreground">
                            <Clock className="w-3 h-3 ml-1" />
                            {step.DurationMinutes} د
                          </Badge>
                        )}
                      </div>
                      {step.TitleEn.trim() && step.TitleAr.trim() && (
                        <p className="text-xs text-muted-foreground" dir="ltr">{step.TitleEn}</p>
                      )}
                      {detail ? (
                        <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">{detail}</p>
                      ) : (
                        <p className="text-xs text-muted-foreground">بدون تفصيل</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          <div className="flex justify-end mt-4">
            <Button
              variant="outline"
              onClick={() => setStepsPreviewOpen(false)}
              className="border-border hover:bg-surface-muted"
            >
              إغلاق
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Category Modal */}
      <Dialog open={categoryModalOpen} onOpenChange={setCategoryModalOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl">
              {editingCategory ? 'تعديل الفئة' : 'فئة جديدة'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="categoryName">اسم الفئة *</Label>
              <Input
                id="categoryName"
                value={categoryFormData.CatName}
                onChange={(e) => setCategoryFormData({...categoryFormData, CatName: e.target.value})}
                className="bg-muted border-border text-foreground"
                placeholder="أدخل اسم الفئة"
              />
            </div>
            <div>
              <Label htmlFor="categoryDescription">الوصف</Label>
              <Textarea
                id="categoryDescription"
                value={categoryFormData.Description}
                onChange={(e) => setCategoryFormData({...categoryFormData, Description: e.target.value})}
                className="bg-muted border-border text-foreground"
                placeholder="وصف الفئة (اختياري)"
                rows={3}
              />
            </div>
            <div className="flex items-center gap-2">
              <Switch
                id="categoryActive"
                checked={categoryFormData.isActive}
                onCheckedChange={(checked) => setCategoryFormData({...categoryFormData, isActive: checked})}
              />
              <Label htmlFor="categoryActive">فئة نشطة</Label>
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-6">
            <Button
              variant="outline"
              onClick={() => setCategoryModalOpen(false)}
              className="border-border hover:bg-surface-muted"
            >
              إلغاء
            </Button>
            <Button
              onClick={saveCategory}
              disabled={categorySaving}
              className="bg-primary hover:bg-primary/85 text-primary-foreground"
            >
              {categorySaving ? (
                <>
                  <Loader2 className="w-4 h-4 ml-2 animate-spin" />
                  جاري الحفظ...
                </>
              ) : (
                editingCategory ? 'تحديث' : 'إضافة'
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Restore soft-deleted service */}
      <Dialog
        open={restoreConfirmOpen}
        onOpenChange={(open) => {
          if (restoreSaving) return;
          setRestoreConfirmOpen(open);
          if (!open) setRestoreTarget(null);
        }}
      >
        <DialogContent className="bg-card border-border text-foreground sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl">استعادة الخدمة</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-foreground leading-relaxed">
            هل تريد استعادة الخدمة
            {restoreTarget ? (
              <> «<span className="text-foreground font-medium">{restoreTarget.ProName}</span>» </>
            ) : (
              ' '
            )}
            وإعادتها إلى الحالة النشطة؟ لن يتم إنشاء سجل جديد.
          </p>
          {restoreTarget && !serviceDataQuality({ ...restoreTarget, isDeleted: false }).publicBookable && (
            <p className="text-xs text-warning mt-3 leading-relaxed border border-warning/50 rounded-md p-2 bg-warning-soft">
              الاستعادة لا تتجاوز قواعد الحجز العام. هذه الخدمة لن تظهر في كتالوج الحجز العام حتى تكتمل
              المدة والسعر والتصنيف كخدمة صالون (وليست منتجًا أو صف اختبار).
            </p>
          )}
          <div className="flex justify-end gap-2 mt-6">
            <Button
              variant="outline"
              onClick={() => {
                if (restoreSaving) return;
                setRestoreConfirmOpen(false);
                setRestoreTarget(null);
              }}
              disabled={restoreSaving}
              className="border-border hover:bg-surface-muted"
            >
              إلغاء
            </Button>
            <Button
              onClick={confirmRestoreService}
              disabled={restoreSaving}
              className="bg-success hover:bg-success/85 text-success-foreground"
            >
              {restoreSaving ? (
                <>
                  <Loader2 className="w-4 h-4 ml-2 animate-spin" />
                  جاري الاستعادة...
                </>
              ) : (
                <>
                  <RotateCcw className="w-4 h-4 ml-2" />
                  تأكيد الاستعادة
                </>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Toasts */}
      <div className="fixed bottom-4 left-4 z-[100] flex flex-col gap-2 max-w-sm">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg ${
              toast.type === 'success'
                ? 'bg-success-soft border-success/40 text-success'
                : 'bg-destructive-soft border-destructive/40 text-destructive'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
