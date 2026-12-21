'use client';

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Search, X, LayoutGrid, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import SidebarThemeSwitch from '@/components/theme/SidebarThemeSwitch';
import type { NavItem, NavMainGroup } from './nav-config';

type Shortcut = { href: string; label: string; Icon: LucideIcon };
type Props = {
  pathname: string;
  groups: NavMainGroup[];
  shortcuts: Shortcut[];
  brand: ReactNode;
  brandTitle: string;
  itemBadge: (item: NavItem) => ReactNode;
};
type Destination = { href: string; label: string; icon: LucideIcon; context: string; group: string; item?: NavItem };
const SEARCH = '__search';
// Scroll a horizontal track just enough to reveal a child, touching only
// the track's own scroll position (scrollIntoView would also scroll
// ancestor scrollers such as the app shell's <main>).
function revealInTrack(track:HTMLElement, child:HTMLElement) {
  const tRect=track.getBoundingClientRect();
  const cRect=child.getBoundingClientRect();
  if (cRect.left<tRect.left) track.scrollBy({left:cRect.left-tRect.left-8,behavior:'auto'});
  else if (cRect.right>tRect.right) track.scrollBy({left:cRect.right-tRect.right+8,behavior:'auto'});
}
const SHORTCUTS = '__shortcuts';

export function normalizeNavSearch(value: string) {
  return value.toLowerCase().normalize('NFKC').replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').trim();
}

export function findActiveDestination<T extends {href:string}>(destinations: T[], pathname: string, query: string): T | undefined {
  const actual = new URLSearchParams(query);
  let best: T | undefined;
  let score = -1;
  for (const destination of destinations) {
    const [path, search = ''] = destination.href.split('?');
    if (pathname !== path && !pathname.startsWith(path + '/')) continue;
    const params = [...new URLSearchParams(search).entries()];
    if (params.length && (pathname !== path || params.some(([key, value]) => !actual.getAll(key).includes(value)))) continue;
    const rank = path.length * 100 + params.length;
    if (rank > score) { best = destination; score = rank; }
  }
  return best;
}

export default function TopNav({ pathname, groups, shortcuts, brand, brandTitle, itemBadge }: Props) {
  const searchParams = useSearchParams();
  const query = searchParams?.toString() ?? '';
  const [open, setOpen] = useState<string | null>(null);
  const [term, setTerm] = useState('');
  const root = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({start:false,end:false});
  const focusPanel = useRef(false);
  const panelId = useId();
  const destinations = useMemo<Destination[]>(() => [
    ...shortcuts.map(s => ({href:s.href,label:s.label,icon:s.Icon,context:'اختصارات',group:SHORTCUTS})),
    ...groups.flatMap(g => g.subs.flatMap(s => s.items.map(item => ({
      href:item.href,label:item.label,icon:item.icon,context:g.title+' · '+s.title,group:g.title,item,
    })))),
  ], [groups, shortcuts]);
  const active = findActiveDestination(destinations, pathname, query);
  const results = useMemo(() => {
    const tokens = normalizeNavSearch(term).split(/\s+/).filter(Boolean);
    const seen = new Set<string>();
    return destinations.filter(d => {
      const matches = tokens.every(t => normalizeNavSearch(d.label+' '+d.context+' '+d.href).includes(t));
      if (!matches || seen.has(d.href)) return false;
      seen.add(d.href);
      return true;
    });
  }, [destinations,term]);
  const group = groups.find(g => g.title === open);
  const panelOpen = open === SEARCH || (open === SHORTCUTS && shortcuts.length > 0) || Boolean(group);

  function toggle(id:string, target:HTMLElement, keyboard=false) {
    focusPanel.current=keyboard;
    opener.current=target;
    setTerm('');
    setOpen(previous => previous === id ? null : id);
  }

  useEffect(() => { setOpen(null); setTerm(''); }, [pathname, query]);
  useEffect(() => {
    if (open === SEARCH) searchInput.current?.focus({preventScroll:true});
    else if (open && focusPanel.current) panel.current?.querySelector<HTMLElement>('a')?.focus({preventScroll:true});
  }, [open]);
  useEffect(() => {
    function onPointer(e:PointerEvent) {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(null);
    }
    function onKey(e:KeyboardEvent) {
      if (e.key === 'Escape' && open !== null) {
        e.preventDefault(); setOpen(null); opener.current?.focus({preventScroll:true});
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && root.current?.getClientRects().length) {
        if (e.defaultPrevented) return;
        const target = e.target;
        if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
        e.preventDefault();
        focusPanel.current=false;
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setTerm(''); setOpen(SEARCH);
      }
    }
    document.addEventListener('pointerdown',onPointer);
    document.addEventListener('keydown',onKey);
    return () => { document.removeEventListener('pointerdown',onPointer); document.removeEventListener('keydown',onKey); };
  }, [open]);
  useEffect(() => {
    const media=window.matchMedia('(min-width: 1024px)');
    function onChange(){ if (!media.matches) setOpen(null); }
    media.addEventListener('change',onChange);
    return ()=>media.removeEventListener('change',onChange);
  },[]);

  useEffect(() => {
    const el = track.current;
    if (!el) return;
    function measure() {
      if (!el) return;
      const bounds=el.getBoundingClientRect();
      const first=el.firstElementChild?.getBoundingClientRect();
      const last=el.lastElementChild?.getBoundingClientRect();
      const start=Boolean(first && first.right>bounds.right+2);
      const end=Boolean(last && last.left<bounds.left-2);
      setOverflow(old=>old.start===start && old.end===end?old:{start,end});
    }
    measure();
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(measure);
    observer?.observe(el);
    Array.from(el.children).forEach(child=>observer?.observe(child));
    el.addEventListener('scroll',measure,{passive:true});
    return ()=>{observer?.disconnect();el.removeEventListener('scroll',measure);};
  },[groups,shortcuts.length]);
  useEffect(()=>{
    const el=track.current;
    const selected=el?.querySelector<HTMLElement>('[data-active="true"]');
    if (selected && el && el.scrollWidth>el.clientWidth+2) revealInTrack(el,selected);
  },[active?.group]);
  // Reveal the active destination inside an opened panel (block: nearest,
  // panel's own scrollTop only — never the page). Skipped for search and
  // for keyboard opens, where focus placement owns the scroll position.
  useEffect(()=>{
    if (!panelOpen || open===SEARCH || focusPanel.current) return;
    const el=panel.current;
    const selected=el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !selected) return;
    const pRect=el.getBoundingClientRect();
    const aRect=selected.getBoundingClientRect();
    if (aRect.top<pRect.top) el.scrollTop-=pRect.top-aRect.top+8;
    else if (aRect.bottom>pRect.bottom) el.scrollTop+=aRect.bottom-pRect.bottom+8;
  },[panelOpen,open]);
  function reveal(direction:'start'|'end') {
    const el=track.current;
    if (!el) return;
    const bounds=el.getBoundingClientRect();
    const children=Array.from(el.children) as HTMLElement[];
    const candidate=direction==='start'
      ? children.reverse().find(child=>child.getBoundingClientRect().right>bounds.right+2)
      : children.find(child=>child.getBoundingClientRect().left<bounds.left-2);
    if (candidate) revealInTrack(el,candidate);
  }
  const arrowClass='flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
  const triggerClass = (selected:boolean, expanded:boolean) => cn(
    'flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-semibold transition-colors xl:px-3 xl:text-sm',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    selected || expanded ? 'bg-brand-soft text-brand' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
  );

  const renderDestination = (d:Destination, showContext=false) => {
    const Icon=d.icon;
    const selected=d.href===active?.href;
    return <Link key={d.href} href={d.href} onClick={e=>{if(d.href===pathname+(query?'?'+query:''))e.preventDefault();setOpen(null);}} aria-current={selected?'page':undefined}
      className={cn('group flex min-h-10 min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected?'bg-brand-soft font-semibold text-brand':'text-foreground hover:bg-muted')}>
      <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg',selected?'bg-brand text-brand-foreground':'bg-muted text-muted-foreground group-hover:text-foreground')}>
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block leading-snug">{d.label}</span>
        {showContext && <span className="mt-0.5 block text-xs text-muted-foreground">{d.context}</span>}
      </span>
      {d.item && itemBadge(d.item)}
      {selected && <span className="size-1.5 shrink-0 rounded-full bg-brand" aria-hidden />}
    </Link>;
  };

  return (
    <nav ref={root} dir="rtl" aria-label="التنقل الرئيسي" className="relative z-40 hidden shrink-0 border-b border-topbar-border bg-topbar-background text-topbar-foreground lg:block">
      <div className="flex min-h-14 min-w-0 items-center gap-2 px-3 xl:gap-4 xl:px-5">
        <div className="flex shrink-0 items-center gap-2 border-e border-border pe-3">
          {brand}
          <span className="max-w-28 truncate text-sm font-bold xl:max-w-40">{brandTitle}</span>
        </div>
        {overflow.start && <button type="button" className={arrowClass} onClick={()=>reveal('start')} aria-label="عرض الأقسام على اليمين"><ChevronRight className="size-4" aria-hidden /></button>}
        <div ref={track} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto py-1 scrollbar-luxury xl:gap-1">
          {groups.map(g => {
            const Icon=g.meta.icon;
            const selected=active?.group===g.title;
            return <button key={g.title} type="button" data-active={selected} aria-expanded={open===g.title}
              aria-controls={open===g.title?panelId:undefined} onClick={e=>toggle(g.title,e.currentTarget,e.detail===0)}
              onKeyDown={e=>{if(e.key==='ArrowDown'){e.preventDefault();if(open===g.title) panel.current?.querySelector<HTMLElement>('a')?.focus({preventScroll:true});else toggle(g.title,e.currentTarget,true);}}}
              className={triggerClass(selected,open===g.title)}>
              <Icon className="hidden size-4 shrink-0 xl:block" aria-hidden />
              {g.title}
              <ChevronDown className={cn('size-3 shrink-0 motion-safe:transition-transform',open===g.title&&'rotate-180')} aria-hidden />
            </button>;
          })}
          {shortcuts.length>0 && <button type="button" data-active={active?.group===SHORTCUTS} aria-expanded={open===SHORTCUTS}
            aria-controls={open===SHORTCUTS?panelId:undefined} onClick={e=>toggle(SHORTCUTS,e.currentTarget,e.detail===0)}
            onKeyDown={e=>{if(e.key==='ArrowDown'){e.preventDefault();if(open===SHORTCUTS) panel.current?.querySelector<HTMLElement>('a')?.focus({preventScroll:true});else toggle(SHORTCUTS,e.currentTarget,true);}}}
            className={triggerClass(active?.group===SHORTCUTS,open===SHORTCUTS)}>
            <LayoutGrid className="size-4 shrink-0" aria-hidden /> اختصارات
            <ChevronDown className={cn('size-3 motion-safe:transition-transform',open===SHORTCUTS&&'rotate-180')} aria-hidden />
          </button>}
        </div>
        {overflow.end && <button type="button" className={arrowClass} onClick={()=>reveal('end')} aria-label="عرض الأقسام على اليسار"><ChevronLeft className="size-4" aria-hidden /></button>}
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={e=>toggle(SEARCH,e.currentTarget)} aria-expanded={open===SEARCH}
            aria-controls={open===SEARCH?panelId:undefined} title="بحث في الصفحات (Ctrl+K)"
            className={cn(triggerClass(false,open===SEARCH),'border border-border')} aria-label="بحث في الصفحات">
            <Search className="size-4" aria-hidden /><span className="hidden 2xl:inline">بحث</span>
            <kbd className="hidden rounded border border-border px-1 text-[10px] text-muted-foreground 2xl:inline" dir="ltr">Ctrl K</kbd>
          </button>
          <SidebarThemeSwitch />
        </div>
      </div>
      {panelOpen && (
        <div ref={panel} id={panelId} className="absolute inset-x-3 top-full mt-2 max-h-[min(70dvh,calc(100dvh-5rem))] overflow-y-auto overscroll-contain rounded-2xl border border-border bg-card text-card-foreground shadow-xl motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 motion-safe:duration-150 xl:inset-x-5"
          onBlur={e=>{if(e.relatedTarget instanceof Node && !root.current?.contains(e.relatedTarget)) setOpen(null);}}>
          <div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-border bg-card px-5 py-3">
            <div className="min-w-0 flex-1">
              {open===SEARCH ? <div className="flex items-center gap-2">
                <Search className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <input ref={searchInput} value={term} onChange={e=>setTerm(e.target.value)} placeholder="ابحث عن صفحة أو قسم..."
                  aria-label="ابحث عن صفحة أو قسم" className="h-10 w-full rounded-lg bg-muted px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
                  onKeyDown={e=>{if(e.key==='ArrowDown'){e.preventDefault();panel.current?.querySelector<HTMLElement>('a')?.focus({preventScroll:true});}}}/>
              </div> : <>
                <h2 className="text-base font-bold">{group?.title ?? 'اختصارات النظام'}</h2>
                <p className="text-xs text-muted-foreground">{group?.description ?? 'وصول سريع إلى صفحاتك الرئيسية'}</p>
              </>}
            </div>
            <button type="button" aria-label="إغلاق قائمة التنقل" className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              onClick={()=>{setOpen(null);opener.current?.focus({preventScroll:true});}}><X className="size-4" aria-hidden /></button>
          </div>
          {open===SEARCH ? (
            <div className="p-4">
              <p className="mb-2 px-2 text-xs text-muted-foreground" aria-live="polite">{results.length} صفحة متاحة</p>
              <div className="grid grid-cols-2 gap-1 xl:grid-cols-3">
                {results.map(d=>renderDestination(d,true))}
              </div>
              {!results.length && <p className="py-10 text-center text-sm text-muted-foreground">مفيش صفحات مطابقة للبحث.</p>}
            </div>
          ) : open===SHORTCUTS ? (
            <div className="grid grid-cols-3 gap-2 p-4">
              {destinations.filter(d=>d.group===SHORTCUTS).map(d=>renderDestination(d))}
            </div>
          ) : group ? (
            <div className="grid grid-cols-2 gap-5 p-5 xl:grid-cols-4">
              {group.subs.map(section=>{
                const Icon=section.icon;
                const wide=section.items.length>9;
                return <section key={section.title} className={cn('min-w-0',wide&&'col-span-2')}>
                  <h3 className="mb-2 flex items-center gap-2 border-b border-border pb-2 text-xs font-bold text-muted-foreground">
                    <Icon className="size-4 text-brand" aria-hidden />{section.title}
                  </h3>
                  <div className={cn('grid gap-1',wide?'grid-cols-2':'grid-cols-1')}>
                    {section.items.map(item=>renderDestination({href:item.href,label:item.label,icon:item.icon,context:section.title,group:group.title,item}))}
                  </div>
                </section>;
              })}
            </div>
          ) : null}
          <div className="flex items-center gap-2 border-t border-border px-5 py-2 text-xs text-muted-foreground">
            <ArrowLeft className="size-3.5" aria-hidden /> اختار صفحة للانتقال إليها مباشرة
          </div>
        </div>
      )}
    </nav>
  );
}
