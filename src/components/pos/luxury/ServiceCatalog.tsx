'use client';

import { useState, useEffect, useMemo, useRef, useDeferredValue, useCallback } from 'react';
import { Plus, Flame, Clock, LayoutGrid } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Service, Barber, CartItem } from '@/lib/types';
import { getCategoryTheme } from '@/lib/categoryTheme';
import { useHistoryEntryState } from '@/lib/useHistoryEntryState';
import { searchServices, resolveVisibleServices } from '@/lib/serviceSearch';
import ServiceSearchInput from '@/components/pos/ServiceSearchInput';
import { Skeleton } from '@/components/ui/skeleton';

interface ServiceCatalogProps {
  services: Service[];
  loading?: boolean;
  selectedBarber: Barber | null;
  onAddItem: (item: CartItem) => void;
}

interface CategoryTab {
  id: string;  // 'all' for all categories, otherwise CatID as string
  name: string;
  icon: React.ReactNode;
  count: number;
}


// Fallback images when ImageUrl is not set in the database
const getServiceImage = (serviceName: string, category: string): string => {
  const images: Record<string, string> = {
    'hair': '/services/haircut.jpg',
    'beard': '/services/beard.jpeg',
    'care': '/services/basic.jpeg',
    'packages': '/services/hb.jpeg',
  };

  if (serviceName.includes('قص') || serviceName.includes('شعر')) return images['hair'];
  if (serviceName.includes('ذقن') || serviceName.includes('عادي')) return images['beard'];
  if (serviceName.includes('عناية') || serviceName.includes('بشرة')) return images['care'];

  return images[category] || images['hair'];
};

// Service duration mapping
const getServiceDuration = (serviceName: string): number => {
  const durations: Record<string, number> = {
    'قص شعر فاخر': 40,
    'قص شعر عادي': 30,
    'حلاقة الذقن': 20,
    'تصفيف شعر': 25,
  };
  return durations[serviceName] || 30;
};

export default function ServiceCatalog({ services, selectedBarber, onAddItem, loading = false }: ServiceCatalogProps) {
  const [activeTab, setActiveTab] = useHistoryEntryState<string>('pos-service-category', 'hot', (v): v is string => typeof v === 'string');
  const [serviceSearchQuery, setServiceSearchQuery] = useHistoryEntryState<string>('pos-service-search', '', (v): v is string => typeof v === 'string');
  const deferredSearchQuery = useDeferredValue(serviceSearchQuery);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const clearSearch = useCallback(() => {
    setServiceSearchQuery('');
  }, []);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.key !== '/') return;

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isEditable =
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable;

      if (isEditable) return;

      event.preventDefault();
      searchInputRef.current?.focus();
    };

    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, []);

  // Auto-select first service when barber is selected (if cart is empty)
  useEffect(() => {
    if (selectedBarber && services.length > 0) {
      // Check if we should auto-select (only when no items in cart)
      // This will be handled by the parent component
    }
  }, [selectedBarber, services]);

  // Real categories stay independent of the virtual Hot and All shortcuts.
  const categoryTabs: CategoryTab[] = useMemo(() => {
    const groups = new Map<number | null, { id: number | null; name: string; canonicalName: string; count: number; rank: number | null; position: number }>();
    for (const svc of services) {
      const catId=svc.CatID??null;
      let category=groups.get(catId);
      if(!category){
        const rank=typeof svc.CategorySortOrder==='number' && Number.isFinite(svc.CategorySortOrder) ? svc.CategorySortOrder : null;
        category={id:catId,name:svc.CatNameAr?.trim()||svc.CatName||'أخرى',canonicalName:svc.CatName||'أخرى',count:0,rank,position:groups.size};
        groups.set(catId,category);
      }
      category.count++;
    }
    const ordered=[...groups.values()].sort((a,b)=>{
      if(a.id===null&&b.id!==null)return 1;
      if(b.id===null&&a.id!==null)return -1;
      if(a.rank!==null&&b.rank!==null)return a.rank-b.rank || (a.id??0)-(b.id??0);
      if(a.rank!==null)return -1;
      if(b.rank!==null)return 1;
      return a.position-b.position;
    });
    return [
      {id:'hot',name:'الأكثر طلباً',icon:<Flame className="w-4 h-4"/>,count:Math.min(10,services.filter(s=>s.SalesCount>0).length)},
      {id:'all',name:'الكل',icon:<LayoutGrid className="w-4 h-4"/>,count:services.length},
      ...ordered.map(cat=>({id:cat.id===null?'uncategorized':String(cat.id),name:cat.name,
        icon:<span style={{fontSize:'14px',lineHeight:1}}>{getCategoryTheme(cat.canonicalName,cat.id).emoji}</span>,count:cat.count})),
    ];
  }, [services]);

  // Filter services by active category
  const categoryServices = useMemo(() => {
    if (activeTab === 'hot') {
      // Return top 10 most popular services
      return services
        .filter(s => s.SalesCount > 0)
        .sort((a, b) => b.SalesCount - a.SalesCount)
        .slice(0, 10);
    }
    if (activeTab === 'all') return services;
    if (activeTab === 'uncategorized') return services.filter(s=>s.CatID==null);
    const activeCatId = parseInt(activeTab);
    return services.filter(s => s.CatID === activeCatId);
  }, [services, activeTab]);

  const filteredServices = useMemo(() => {
    return resolveVisibleServices(services, categoryServices, deferredSearchQuery);
  }, [services, categoryServices, deferredSearchQuery]);

  const isSearchActive = serviceSearchQuery.trim().length > 0;

  // Get hot threshold (top 3 by sales from filtered services)
  const hotThreshold = useMemo(() => {
    const sorted = [...filteredServices].sort((a, b) => b.SalesCount - a.SalesCount);
    return sorted[2]?.SalesCount ?? 0;
  }, [filteredServices]);

  // Module-level counter for unique IDs
  const [itemCounter, setItemCounter] = useState(0);

  // A service pressed before a barber waits here and is added as soon as the barber is chosen,
  // so the cashier can work in either order.
  const [pendingService, setPendingService] = useState<Service | null>(null);

  const handleAddService = (svc: Service) => {
    if (!selectedBarber) {
      setPendingService(svc);
      if (typeof document !== 'undefined') {
        const pickers = Array.from(document.querySelectorAll<HTMLElement>('[data-drvo-tour="pos-employee"]'));
        pickers.find(el => el.offsetParent !== null)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }
    addServiceFor(svc, selectedBarber);
  };

  useEffect(() => {
    if (!selectedBarber || !pendingService) return;
    addServiceFor(pendingService, selectedBarber);
    setPendingService(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBarber, pendingService]);

  function addServiceFor(svc: Service, barber: Barber) {
    const newCounter = itemCounter + 1;
    setItemCounter(newCounter);
    const selectedBarber = barber;

    const item: CartItem = {
      id: `svc-${svc.ProID}-${selectedBarber.EmpID}-${newCounter}`,
      // id: `${Date.now()}-${Math.random()}`.slice(0, 50), // fallback unique id
      ProID: svc.ProID,
      ProName: svc.ProName,
      EmpID: selectedBarber.EmpID,
      EmpName: selectedBarber.EmpName,
      SPrice: svc.SPrice1,
      Bonus: svc.Bonus ?? 0,
      Qty: 1,
      Dis: 0,
      DisVal: 0,
      SPriceAfterDis: svc.SPrice1,
    };
    onAddItem(item);
  }

  return (
    <div className="w-full">
      {/* Section Header + Search */}
      <div className="mb-4 flex flex-col gap-3">
        <h3 className="text-lg font-bold text-foreground">اختر الخدمة</h3>

        <div className="flex flex-col gap-2 min-[480px]:flex-row min-[480px]:items-start min-[480px]:justify-between min-[480px]:gap-4">
          <ServiceSearchInput
            ref={searchInputRef}
            value={serviceSearchQuery}
            onChange={setServiceSearchQuery}
            onClear={clearSearch}
            resultCount={isSearchActive ? filteredServices.length : undefined}
            className="w-full min-[480px]:w-[min(100%,480px)] min-[480px]:max-w-[480px] min-[480px]:min-w-[280px]"
          />
          <div className="flex shrink-0 items-center gap-2 self-start pt-2 min-[480px]:pt-2.5">
            <span className="text-xs text-muted-foreground">الأكثر طلباً</span>
            <Flame className="h-4 w-4 text-warning" />
          </div>
        </div>
      </div>

      {loading && services.length === 0 ? (
        <div aria-busy="true" aria-label="جاري تحميل الخدمات">
          <div className="mb-4 flex gap-2 overflow-hidden">
            {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-11 w-28 shrink-0 rounded-lg md:h-9" />)}
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] sm:gap-3">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div key={i} className="overflow-hidden rounded-xl border border-border bg-surface">
                <Skeleton className="h-16 rounded-none sm:h-[4.5rem]" />
                <div className="space-y-2 p-2.5">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-10 w-full rounded-lg" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
      <>
      {/* Category Tabs */}
      <div className="scroll-fade-x scrollbar-none md:scrollbar-luxury -mx-1 mb-4 flex items-center gap-2 overflow-x-auto ps-1 pe-5 pb-2">
        {categoryTabs.map((tab) => {
          const isActive = activeTab === tab.id;
          // DRVO: one consistent selected state (Plum = navigation context).
          const activeStyle = {
            backgroundColor: 'var(--brand)',
            color: 'var(--brand-foreground)',
            borderColor: 'var(--brand)',
            border: '1px solid',
          };

          const inactiveStyle = {
            backgroundColor: 'var(--surface)',
            color: 'var(--muted-foreground)',
            borderColor: 'var(--border)',
            border: '1px solid',
          };

          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              style={isActive ? activeStyle : inactiveStyle}
              className="flex h-9 max-md:h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[0.8125rem] font-semibold transition-colors"
            >
              {tab.icon}
              <span>{tab.name}</span>
              <span style={{
                fontSize: '11px', padding: '1px 6px', borderRadius: '9999px',
                backgroundColor: isActive ? 'color-mix(in srgb, var(--background) 20%, transparent)' : 'color-mix(in srgb, var(--foreground) 8%, transparent)',
                color: isActive ? 'inherit' : 'var(--muted-foreground)',
              }}>
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {!selectedBarber && (
        <div role="status" data-testid="pos-need-barber" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning-soft px-3 py-2 text-sm font-semibold text-warning">
          <span>{pendingService ? `اختار الحلاق، و«${pendingService.ProNameAr || pendingService.ProName}» هتتضاف لوحدها.` : 'اختار الحلاق من فوق، وبعدها دوس على الخدمة. أو دوس على الخدمة الأول وهي تستنى.'}</span>
          {pendingService && <button type="button" className="text-xs underline" onClick={() => setPendingService(null)}>إلغاء</button>}
        </div>
      )}

      {/* Services Grid */}
      <div className="grid min-w-0 grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2.5 sm:gap-3">
        {filteredServices.map((svc) => {
          const isHot = svc.SalesCount >= hotThreshold && svc.SalesCount > 0;
          const duration = getServiceDuration(svc.ProName);
          const rawImage = svc.ImageUrl?.trim().replace(/\\/g, '/');
          const imageUrl = rawImage
            ? (/^(https?:)?\/\//.test(rawImage) || rawImage.startsWith('/') ? rawImage : `/${rawImage}`)
            : getServiceImage(svc.ProName, svc.CatName || '');
          const isDisabled = false;
          const isPending = pendingService?.ProID === svc.ProID;

          return (
            <div
              key={svc.ProID}
              className={cn(
                'group relative overflow-hidden rounded-xl border border-border bg-surface transition-all duration-300',
                isPending && 'border-warning ring-2 ring-warning/50',
                !isDisabled && 'hover:border-primary/40 hover:shadow-md',
                isDisabled && 'cursor-not-allowed'
              )}
            >
              {/* Hot Badge */}
              {isHot && (
                <div className="absolute end-2 top-2 z-10" title="الأكثر طلباً">
                  <div className="flex h-6 w-6 items-center justify-center rounded-full bg-warning text-warning-foreground shadow-sm">
                    <Flame className="h-3.5 w-3.5" aria-label="الأكثر طلباً" />
                  </div>
                </div>
              )}

              {/* Service Image: themed placeholder behind the photo so a
                  slow/broken image never shows a blank charcoal band. */}
              <div className="relative flex h-14 items-center justify-center overflow-hidden bg-primary-soft sm:h-[4.5rem]">
                <LayoutGrid className="h-6 w-6 text-primary/40" aria-hidden />
                <img loading="lazy" decoding="async"
                  src={imageUrl}
                  alt={svc.ProName}
                  onError={(e) => {
                    const img = e.currentTarget;
                    const fallback = getServiceImage(svc.ProName, svc.CatName || '');
                    if (!img.src.endsWith(fallback)) img.src = fallback;
                    else img.style.display = 'none';
                  }}
                  className="absolute inset-0 h-full w-full object-cover object-[50%_35%] transition-transform duration-300 group-hover:scale-105"
                />
                
              </div>

              {/* Service Info */}
              <div className="p-2.5">
                {/* Service Name */}
                <div className="mb-1.5">
                  <h4 className="line-clamp-2 text-sm font-medium leading-snug text-foreground">
                    {svc.ProNameAr || svc.ProName}
                  </h4>
                  {svc.ProNameAr && svc.ProName !== svc.ProNameAr && (
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground max-sm:hidden">
                      {svc.ProName}
                    </p>
                  )}
                </div>

                {/* Price & Duration */}
                <div className="mb-2 flex items-center justify-between gap-1">
                  <span className="num text-base font-bold text-foreground">
                    {svc.SPrice1} <span className="text-xs">ج.م</span>
                  </span>
                  <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
                    <Clock className="h-3 w-3" />
                    <span className="text-[11px]">{duration} د</span>
                  </div>
                </div>

                {/* Add Button */}
                <button
                  type="button"
                  onClick={() => handleAddService(svc)}
                  disabled={isDisabled}
                  className={cn(
                    'flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-all',
                    isDisabled
                      ? 'cursor-not-allowed border border-border bg-muted text-muted-foreground'
                      : 'border border-primary/30 bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground active:scale-95'
                  )}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {isPending ? 'مستنية الحلاق' : 'إضافة'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* No Services Message */}
      {!loading && filteredServices.length === 0 && (
        <div className="py-12 text-center">
          {isSearchActive ? (
            <div className="mx-auto max-w-sm space-y-4">
              <div className="space-y-2">
                <p className="text-base font-semibold text-foreground">لم نجد خدمة مطابقة</p>
                <p className="text-sm text-muted-foreground">
                  جرّب كتابة اسم أقصر أو استخدم كلمة مثل حلاقة، دقن أو بشرة.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={clearSearch}
                  className="rounded-xl border border-primary/40 bg-primary/10 px-4 py-2 text-sm font-medium text-primary transition-colors hover:bg-primary/20"
                >
                  مسح البحث
                </button>
                {activeTab !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('all')}
                    className="rounded-xl border border-border bg-surface px-4 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground"
                  >
                    عرض كل الخدمات
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">لا توجد خدمات في هذا القسم</p>
          )}
        </div>
      )}
      </>
      )}
    </div>
  );
}
