'use client';

import { useState, useEffect, useMemo, useCallback, useRef, Suspense, type MouseEvent as ReactMouseEvent, type ReactNode, type TouchEvent as ReactTouchEvent } from 'react';
import { usePermissions } from '@/components/providers/PermissionsProvider';
import { useTenantShell } from '@/components/tenant/TenantShellProvider';
import { brandPrintTitle, brandWordmark } from '@/platform/branding/brandProfile';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown, Menu, X, MonitorPlay, Crown, ServerCog } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  NAV_SECTIONS, NAV_CATEGORIES,
  isRouteActive as navIsRouteActive,
  getActiveSectionTitle,
  getActiveNavItem,
  getActiveCategoryTitle,
  buildNavTree,
} from './nav-config';
import type { NavItem, NavSection, NavCategory } from './nav-config';
import SidebarThemeSwitch from '@/components/theme/SidebarThemeSwitch';
import { useMobileNav } from '@/components/layout/MobileNavContext';
import { useNavMode, type NavMode } from '@/hooks/useNavMode';
import { cn } from '@/lib/utils';
import TopNav from './TopNav';
import { useWhatsAppAttention } from '@/components/layout/WhatsAppAttentionProvider';
import { snapshotScrollPositions, restoreScrollPositions } from './scrollPreservation';

// ─────────────────────────────────────────────────────────────────────────────
// DRVO App Shell — shared permission-filtered desktop top navigation and mobile drawer.
// Plum marks navigation context (active item), neutrals everywhere else.
// No per-section colours, glows or emojis. Permission / tenant-app filtering
// is unchanged: items come from nav-config and are filtered by canSeePage.
//
// SCROLL RULE: every component used as JSX in this file is defined at module
// scope. Defining a component inside MainNav's body creates a brand-new
// component type on every render, so React unmounts/remounts its whole
// subtree — which reset the mobile drawer's scroll container to the top on
// every tap (expand category/section, badge fetch, pathname change). The
// render* helpers below are plain function calls returning host elements
// inline, so their DOM identity is stable; keep it that way.
// ─────────────────────────────────────────────────────────────────────────────

interface MainNavProps {
  /** Hide mobile header/menu chrome (used on POS mobile layout). */
  suppressMobileChrome?: boolean;
}

function CountBadge({ count, tone = 'danger' }: { count: number; tone?: 'danger' | 'success' }) {
  if (count <= 0) return null;
  return (
    <span
      className={cn(
        'num inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[0.6875rem] font-bold',
        tone === 'danger' ? 'bg-destructive text-destructive-foreground' : 'bg-success text-success-foreground',
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

function BrandMark({ logo, name, className }: { logo: string | null; name: string; className?: string }) {
  return logo ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logo} alt={name} className={cn('object-contain', className)} />
  ) : (
    <div
      className={cn('flex items-center justify-center rounded-lg bg-brand font-bold text-brand-foreground', className)}
      aria-label={name}
    >
      {name.trim().charAt(0)}
    </div>
  );
}

function NavSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-2" aria-hidden>
      {[72, 56, 64, 48, 60].map((w, i) => (
        <div key={i} className="h-7 animate-pulse rounded-md bg-muted" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

function NavModeToggle({ mode, onChange }: { mode: NavMode; onChange: (mode: NavMode) => void }) {
  return (
    <div className="flex items-center gap-0.5 rounded-md border border-sidebar-border bg-muted p-0.5" title="تبديل شكل القائمة">
      {([
        { id: 'tree', label: 'مجمّعة' },
        { id: 'legacy', label: 'مسطّحة' },
      ] as const).map(opt => {
        const active = mode === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            aria-pressed={active}
            className={cn(
              'h-6 rounded px-2 text-[0.6875rem] font-semibold transition-colors',
              active ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

// Expanded category/section state survives drawer close/reopen and page
// navigation within the tab session (not across sessions — a fresh visit
// starts from the active route's context).
const EXPANDED_SECTIONS_KEY = 'pos-nav-expanded-sections';
const EXPANDED_CATEGORIES_KEY = 'pos-nav-expanded-categories';

function readStoredList(key: string, fallback: string[]): string[] {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(v => typeof v === 'string') ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function storeList(key: string, value: string[]) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable (private mode etc.) — expanded state just won't persist.
  }
}

const DRAWER_TRANSITION_MS = 250;

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export default function MainNav({ suppressMobileChrome = false }: MainNavProps) {
  const pathname = usePathname();
  const { isOpen: mobileMenuOpen, close: closeMobileMenu, toggle: toggleMobileMenu } = useMobileNav();
  const { mode: navMode, setMode: setNavMode } = useNavMode();
  const [expandedSections, setExpandedSections] = useState<string[]>(() => readStoredList(EXPANDED_SECTIONS_KEY, ['المدخلات']));
  const [expandedMobileCategories, setExpandedMobileCategories] = useState<string[]>(() =>
    readStoredList(EXPANDED_CATEGORIES_KEY, ['العمليات اليومية']),
  );

  const { canSeePage: canSeePageByRole, access, loading: permLoading, isAuthenticated } = usePermissions();
  const { count: whatsAppAttentionCount } = useWhatsAppAttention();
  const { snapshot: tenantShell, isAppRouteAvailable } = useTenantShell();
  const canSeePage = useCallback(
    (href: string) => (href === '/admin/apps' || href === '/admin/billing' ? canSeePageByRole('/admin/tenant') : canSeePageByRole(href)) && isAppRouteAvailable(href),
    [canSeePageByRole, isAppRouteAvailable],
  );
  const brandName = tenantShell?.brand.displayName ?? '';
  const brandTitle = brandPrintTitle(brandName);
  const brandLogo = tenantShell?.brand.logoUrl ?? null;
  const clubLabel = brandName ? `${brandWordmark(brandName)} CLUB` : 'CLUB';
  const isPlatformOperator = tenantShell?.isPlatformOperator === true;

  // Filter nav sections based on user permissions and the tenant's installed apps
  // 3 states: loading → skeleton | not-authenticated → empty | authenticated → filtered
  const visibleSections = useMemo(() => {
    if (permLoading) return [];
    if (!isAuthenticated || !access) return [];
    return NAV_SECTIONS.map(section => ({
      ...section,
      items: section.items.filter(item => !item.disabled && canSeePage(item.href)),
    })).filter(section => section.items.length > 0);
  }, [access, permLoading, isAuthenticated, canSeePage]);

  // Badge count for payment audit
  const [paymentAuditCount, setPaymentAuditCount] = useState<number>(0);
  useEffect(() => {
    const fetchCount = async () => {
      try {
        const response = await fetch('/api/audit/unspecified-payment-methods/count');
        if (response.ok) {
          const data = await response.json();
          setPaymentAuditCount(data.count || 0);
        }
      } catch {
        // Silent fail - badge will just show 0
      }
    };
    fetchCount();
    const interval = setInterval(fetchCount, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  const isActive = (href: string) => navIsRouteActive(pathname, href);
  const activeSectionTitle = getActiveSectionTitle(pathname);
  const activeNavItem = getActiveNavItem(pathname);
  const activeCategoryTitle = getActiveCategoryTitle(activeSectionTitle);
  const activeDirectLink = useMemo(() => {
    if (navIsRouteActive(pathname, '/operations')) return { label: 'لوحة التشغيل', section: 'اختصار' };
    if (navIsRouteActive(pathname, '/admin/cut-club')) return { label: clubLabel, section: 'اختصار' };
    if (navIsRouteActive(pathname, '/platform')) return { label: 'لوحة المنصة', section: 'اختصار' };
    return null;
  }, [pathname, clubLabel]);

  const currentPageLabel = activeNavItem?.label ?? activeDirectLink?.label ?? null;
  const currentSectionLabel = activeSectionTitle ?? activeDirectLink?.section ?? null;
  const isOperationsRoute = isActive('/operations');

  // ── Drawer mount/visibility: stays mounted through the close transition ──
  const [drawerMounted, setDrawerMounted] = useState(false);
  const [drawerShown, setDrawerShown] = useState(false);
  const [prevMenuOpen, setPrevMenuOpen] = useState(mobileMenuOpen);
  if (prevMenuOpen !== mobileMenuOpen) {
    setPrevMenuOpen(mobileMenuOpen);
    if (mobileMenuOpen) setDrawerMounted(true);
    else setDrawerShown(false);
  }
  const openerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerScrollRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (mobileMenuOpen) {
      wasOpenRef.current = true;
      // Next frame so the enter transition runs from the hidden state.
      let innerRaf = 0;
      const raf = requestAnimationFrame(() => {
        setDrawerShown(true);
        // Wait one more frame: the drawer is inert until the shown state
        // renders, and inert elements cannot take focus.
        innerRaf = requestAnimationFrame(() => {
        // Move focus into the dialog without scrolling anything.
        drawerRef.current?.focus({ preventScroll: true });
        // Reveal the current page's item — only on open, never on
        // expand/badge/pathname re-renders. Adjust the drawer's own
        // scrollTop directly so no ancestor (main/window) can jump.
        const scroller = drawerScrollRef.current;
        const activeLink = scroller?.querySelector<HTMLElement>('[aria-current="page"]');
        if (scroller && activeLink) {
          const sRect = scroller.getBoundingClientRect();
          const aRect = activeLink.getBoundingClientRect();
          if (aRect.top < sRect.top) scroller.scrollTop -= sRect.top - aRect.top + 8;
          else if (aRect.bottom > sRect.bottom) scroller.scrollTop += aRect.bottom - sRect.bottom + 8;
        }
        });
      });
      return () => { cancelAnimationFrame(raf); cancelAnimationFrame(innerRaf); };
    }
    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;
    // Return focus to the opener (unless the user already moved focus
    // somewhere deliberate outside the drawer).
    const active = document.activeElement;
    if (!active || active === document.body || drawerRef.current?.contains(active)) {
      openerRef.current?.focus({ preventScroll: true });
    }
    const timer = window.setTimeout(
      () => setDrawerMounted(false),
      prefersReducedMotion() ? 0 : DRAWER_TRANSITION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [mobileMenuOpen]);

  // Lock body scroll when mobile menu is open; Escape closes it. The app
  // shell itself doesn't scroll (inner <main> does), so this never shifts
  // layout — it only stops scroll chaining / pull-to-refresh behind the
  // drawer. Drawer list keeps its own overscroll-contain.
  useEffect(() => {
    if (!mobileMenuOpen) return;
    // Locking body scroll can reset inner scrollers (<main>) in some
    // browsers; snapshot first and restore after open and after close.
    const snapshot = snapshotScrollPositions();
    const prevBody = document.body.style.overflow;
    const prevRoot = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    const raf = requestAnimationFrame(() => restoreScrollPositions(snapshot));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMobileMenu();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = prevBody;
      document.documentElement.style.overflow = prevRoot;
      restoreScrollPositions(snapshot);
      requestAnimationFrame(() => restoreScrollPositions(snapshot));
      window.removeEventListener('keydown', onKey);
    };
  }, [mobileMenuOpen, closeMobileMenu]);

  // Auto-expand the active section/category/main when navigating
  useEffect(() => {
    if (activeSectionTitle) {
      setExpandedSections(prev => (prev.includes(activeSectionTitle) ? prev : [...prev, activeSectionTitle]));
    }
    if (activeCategoryTitle) {
      setExpandedMobileCategories(prev => (prev.includes(activeCategoryTitle) ? prev : [...prev, activeCategoryTitle]));
    }
  }, [pathname, activeSectionTitle, activeCategoryTitle]);

  useEffect(() => storeList(EXPANDED_SECTIONS_KEY, expandedSections), [expandedSections]);
  useEffect(() => storeList(EXPANDED_CATEGORIES_KEY, expandedMobileCategories), [expandedMobileCategories]);

  const toggleIn = (setter: (fn: (prev: string[]) => string[]) => void) => (title: string) =>
    setter(prev => (prev.includes(title) ? prev.filter(t => t !== title) : [...prev, title]));
  const toggleSection = toggleIn(setExpandedSections);
  const toggleMobileCategory = toggleIn(setExpandedMobileCategories);

  const sectionMap = useMemo(
    () => new Map(visibleSections.map(section => [section.title, section])),
    [visibleSections],
  );

  const mobileCategories = useMemo(
    () =>
      NAV_CATEGORIES.map(category => ({
        ...category,
        sections: category.sectionTitles
          .map(title => sectionMap.get(title))
          .filter((section): section is NavSection => Boolean(section)),
      })).filter(category => category.sections.length > 0),
    [sectionMap],
  );

  const groupedMains = useMemo(() => buildNavTree(visibleSections), [visibleSections]);

  const directLinks = useMemo(
    () =>
      [
        canSeePage('/operations') && { href: '/operations', label: 'لوحة التشغيل', Icon: MonitorPlay },
        canSeePage('/admin/cut-club') && { href: '/admin/cut-club', label: clubLabel, Icon: Crown },
        isPlatformOperator && { href: '/platform', label: 'لوحة المنصة', Icon: ServerCog },
      ].filter(Boolean) as { href: string; label: string; Icon: LucideIcon }[],
    [canSeePage, clubLabel, isPlatformOperator],
  );

  const itemBadge = (item: NavItem): ReactNode => {
    if (item.badge === 'payment-audit') return <CountBadge count={paymentAuditCount} />;
    if (item.badge === 'whatsapp-unread') return <CountBadge count={whatsAppAttentionCount} tone="success" />;
    return null;
  };

  // Swipe toward the anchored edge closes the drawer (threshold on
  // touchend, so vertical list scrolling is never hijacked).
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const onDrawerTouchStart = (e: ReactTouchEvent) => {
    const t = e.touches[0];
    touchStartRef.current = t ? { x: t.clientX, y: t.clientY } : null;
  };
  const onDrawerTouchEnd = (e: ReactTouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    // Drawer anchors at inline-start: right in RTL (close = swipe right),
    // left in LTR (close = swipe left).
    const rtl = document.documentElement.dir
      ? document.documentElement.dir === 'rtl'
      : drawerRef.current
        ? getComputedStyle(drawerRef.current).direction === 'rtl'
        : true;
    const towardClose = rtl ? dx : -dx;
    if (towardClose > 72 && Math.abs(dx) > Math.abs(dy) * 1.5) closeMobileMenu();
  };

  // ── Shared item link ───────────────────────────────────────────────────────
  const itemClass = (active: boolean) =>
    cn(
      'group relative flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[0.8125rem] transition-colors',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
      active
        ? 'bg-sidebar-active font-semibold text-sidebar-active-foreground before:absolute before:inset-y-1.5 before:start-0 before:w-[3px] before:rounded-full before:bg-brand'
        : 'text-sidebar-foreground hover:bg-sidebar-hover',
    );

  // Tapping the page you're already on must not remount it (flash +
  // scroll reset): prevent the navigation, just close the menu.
  const handleNavClick = (href: string, onNavigate?: () => void) => (e: ReactMouseEvent) => {
    if (href === pathname + window.location.search) e.preventDefault();
    onNavigate?.();
  };

  const renderItem = (item: NavItem, onNavigate?: () => void) => {
    const active = isActive(item.href);
    const Icon = item.icon;
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={handleNavClick(item.href, onNavigate)}
        aria-current={active ? 'page' : undefined}
        className={itemClass(active)}
      >
        <Icon className={cn('size-4 shrink-0', active ? 'text-brand' : 'text-muted-foreground group-hover:text-foreground')} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {itemBadge(item)}
      </Link>
    );
  };

  const renderDirectLink = (href: string, label: string, Icon: LucideIcon, onNavigate?: () => void) => {
    const active = isActive(href);
    return (
      <Link key={href} href={href} onClick={handleNavClick(href, onNavigate)} aria-current={active ? 'page' : undefined} className={itemClass(active)}>
        <Icon className={cn('size-4 shrink-0', active ? 'text-brand' : 'text-muted-foreground')} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </Link>
    );
  };

  // ── Section (SUB) renderer ─────────────────────────────────────────────────
  const renderSection = (section: NavSection, onNavigate?: () => void) => {
    const isExpanded = expandedSections.includes(section.title);
    const hasActive = activeSectionTitle === section.title;
    const SectionIcon = section.icon;
    const panelId = `nav-sec-${section.title}`;
    return (
      <div key={section.title} className="mb-0.5">
        <button
          type="button"
          onClick={() => toggleSection(section.title)}
          aria-expanded={isExpanded}
          aria-controls={panelId}
          className={cn(
            'flex min-h-11 w-full items-center gap-2 rounded-md px-2.5 text-xs font-semibold transition-colors',
            hasActive ? 'text-brand' : 'text-muted-foreground hover:bg-sidebar-hover hover:text-foreground',
          )}
        >
          <SectionIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-start">{section.title}</span>
          <ChevronDown className={cn('size-3.5 shrink-0 motion-safe:transition-transform', isExpanded && 'rotate-180')} aria-hidden />
        </button>
        {isExpanded ? (
          <div id={panelId} className="mt-0.5 space-y-0.5 ps-2 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:duration-150">
            {section.items.map(item => renderItem(item, onNavigate))}
          </div>
        ) : null}
      </div>
    );
  };

  // ── Mobile renderers ───────────────────────────────────────────────────────
  const renderMobileCategory = (category: NavCategory & { sections: NavSection[] }) => {
    const isExpanded = expandedMobileCategories.includes(category.title);
    const hasActiveSection = category.sections.some(s => s.title === activeSectionTitle);
    return (
      <div key={category.title} className="mb-2 rounded-xl border border-border bg-card">
        <button
          type="button"
          onClick={() => toggleMobileCategory(category.title)}
          aria-expanded={isExpanded}
          className="flex w-full items-center gap-3 px-3 py-3 text-start"
        >
          <div className="min-w-0 flex-1">
            <p className={cn('text-sm font-bold', hasActiveSection ? 'text-brand' : 'text-foreground')}>{category.title}</p>
            <p className="truncate text-xs text-muted-foreground">{category.description}</p>
          </div>
          <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground motion-safe:transition-transform', isExpanded && 'rotate-180')} aria-hidden />
        </button>
        {isExpanded ? (
          <div className="border-t border-border p-2 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:duration-150">
            {category.sections.map(section => renderSection(section, closeMobileMenu))}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <Suspense fallback={<div className="hidden h-14 shrink-0 border-b border-border bg-topbar-background lg:block" />}>
        <TopNav pathname={pathname} groups={groupedMains} shortcuts={directLinks}
          brand={tenantShell ? <BrandMark logo={brandLogo} name={brandName} className="size-8 text-sm" /> : null}
          brandTitle={brandTitle || brandName} itemBadge={itemBadge} />
      </Suspense>

      {/* ── Mobile / tablet header ───────────────────────────────────────── */}
      <div
        className={cn(
          'app-safe-topbar flex items-center justify-between border-b border-border bg-card lg:hidden',
          isOperationsRoute ? '[--safe-topbar-base-height:2.5rem] px-2' : 'px-3',
          suppressMobileChrome && 'max-md:hidden',
        )}
      >
        <div className={cn('flex min-w-0 items-center', isOperationsRoute ? 'gap-1.5' : 'gap-2.5')}>
          {tenantShell && <BrandMark logo={brandLogo} name={brandName} className={isOperationsRoute ? 'size-6 text-xs' : 'size-8 text-sm'} />}
          <div className="min-w-0">
            <h2 className={cn('truncate font-bold leading-tight text-foreground', isOperationsRoute ? 'text-xs' : 'text-sm')}>{brandTitle}</h2>
            {currentPageLabel && !isOperationsRoute && (
              <p className="mt-0.5 truncate text-[0.6875rem] leading-tight text-muted-foreground">
                {currentSectionLabel && <span>{currentSectionLabel} · </span>}
                {currentPageLabel}
              </p>
            )}
          </div>
        </div>
        <button
          ref={openerRef}
          type="button"
          onClick={() => toggleMobileMenu()}
          aria-label={mobileMenuOpen ? 'إغلاق القائمة' : 'فتح القائمة'}
          aria-expanded={mobileMenuOpen}
          className={cn(
            'flex shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
            'size-11',
          )}
        >
          {mobileMenuOpen ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
        </button>
      </div>

      {/* ── Mobile drawer ─────────────────────────────────────────────────── */}
      {drawerMounted && (
        <div
          className={cn(
            'fixed inset-0 z-50 bg-foreground/30 motion-safe:transition-opacity motion-safe:duration-250 lg:hidden',
            drawerShown ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
          onClick={() => closeMobileMenu()}
          role="dialog"
          aria-modal="true"
          aria-hidden={!drawerShown}
          aria-label="قائمة التنقل"
        >
          <div
            ref={drawerRef}
            tabIndex={-1}
            inert={!drawerShown}
            onTouchStart={onDrawerTouchStart}
            onTouchEnd={onDrawerTouchEnd}
            className={cn(
              'app-safe-drawer absolute inset-y-0 start-0 flex w-[min(92vw,360px)] flex-col border-e border-border bg-background shadow-lg outline-none',
              'motion-safe:transition-transform motion-safe:duration-250 motion-safe:ease-out',
              // Anchored at inline-start: hidden state slides toward that
              // edge (right in RTL, left in LTR).
              drawerShown ? 'translate-x-0' : '-translate-x-full rtl:translate-x-full',
            )}
            onClick={e => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border bg-card p-4 pt-[calc(1rem+var(--app-safe-area-top))]">
              <div className="min-w-0">
                <div className="flex items-center gap-3">
                  {tenantShell && <BrandMark logo={brandLogo} name={brandName} className="size-9 text-base" />}
                  <div className="min-w-0">
                    <h2 className="truncate text-base font-bold text-foreground">{brandTitle}</h2>
                    <p className="text-xs text-muted-foreground">تصفح الصفحات حسب القسم</p>
                  </div>
                </div>
                {currentPageLabel && (
                  <div className="mt-3 break-words rounded-lg bg-brand-soft px-3 py-2 text-xs text-muted-foreground">
                    <span className="font-semibold text-brand">الصفحة الحالية: </span>
                    {activeCategoryTitle && <span>{activeCategoryTitle} › </span>}
                    {currentSectionLabel && <span>{currentSectionLabel} › </span>}
                    <span className="font-medium text-foreground">{currentPageLabel}</span>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => closeMobileMenu()}
                aria-label="إغلاق القائمة"
                className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted"
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>

            {/* Drawer scroll container — inlined (not a nested component)
                so its DOM node and scrollTop survive every re-render. */}
            <div ref={drawerScrollRef} className="flex-1 overflow-y-auto overscroll-contain px-3 py-3 scrollbar-luxury-v">
              {permLoading ? (
                <NavSkeleton />
              ) : isAuthenticated && access ? (
                <>
                  {directLinks.length > 0 && (
                    <div className="mb-3 space-y-0.5">
                      {directLinks.map(link => renderDirectLink(link.href, link.label, link.Icon, closeMobileMenu))}
                    </div>
                  )}
                  {mobileCategories.map(category => renderMobileCategory(category))}
                  {mobileCategories.length === 0 && directLinks.length === 0 && (
                    <p className="py-8 text-center text-sm text-muted-foreground">لا توجد صفحات متاحة</p>
                  )}
                </>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-card p-3 pb-[calc(0.75rem+var(--app-safe-area-bottom))]">
              <NavModeToggle mode={navMode} onChange={setNavMode} />
              <SidebarThemeSwitch />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
