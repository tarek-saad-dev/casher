'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle, ArrowLeft, BarChart3, Boxes, Coins, Crown, Gift, Layers, LifeBuoy, ListOrdered,
  Megaphone, MessageCircle, Package, RefreshCw, Settings, Share2, Star, Store, Ticket, UserCheck, Users, Wrench,
  type LucideIcon,
} from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import StatCard from '@/components/cut-club/StatCard';
import { CardSkeleton } from '@/components/cut-club/LoadingSkeleton';
import { Button } from '@/components/ui/button';

type StoreStats = { activeItems: number; outOfStockItems: number; totalPurchases: number };
type MemberStats = { all: number; active: number; review: number; suspended: number };
type PointsStats = { totalPointsBalance: number; totalLoyaltyClients: number; todayEarnedPoints: number };

type HubLink = { label: string; href: string; icon: LucideIcon; hint: string; badge?: 'review' };
type HubSection = { title: string; icon: LucideIcon; tone: string; links: HubLink[] };

const SECTIONS: HubSection[] = [
  {
    title: 'العضويات', icon: UserCheck, tone: 'text-warning bg-warning-soft border-warning/30',
    links: [
      { label: 'أعضاء CUT CLUB', href: '/admin/cut-club/member-review', icon: UserCheck, badge: 'review',
        hint: 'كل عضو بيتقبل على طول؛ هنا بيظهر بس الرقم اللي عليه أكتر من ملف' },
      { label: 'دعم الأعضاء', href: '/admin/cut-club/member-support', icon: LifeBuoy,
        hint: 'ابحث برقم الموبايل وشوف حالة عضوية العميل' },
    ],
  },
  {
    title: 'النقاط والمستويات', icon: Star, tone: 'text-chart-3 bg-chart-3/10 border-chart-3/30',
    links: [
      { label: 'نقاط العملاء والمستويات', href: '/admin/cut-club/points', icon: Coins,
        hint: 'رصيد كل عميل ومستواه، تعديل يدوي، وعكس نقاط فاتورة' },
    ],
  },
  {
    title: 'المتجر والمكافآت', icon: Store, tone: 'text-info bg-info-soft border-info/30',
    links: [
      { label: 'متجر المكافآت', href: '/admin/cut-club/store', icon: Store, hint: 'المكافآت وأسعارها بالكوينز والجواهر والمخزون' },
      { label: 'صندوق المفاجأة', href: '/admin/cut-club/mystery-box', icon: Gift, hint: 'الجوايز ونسبها والكمية المتاحة' },
      { label: 'مكافآت العملاء', href: '/admin/cut-club/inventory', icon: Package, hint: 'كل مكافأة اشتراها عميل وحالتها' },
    ],
  },
  {
    title: 'الإحالات', icon: Share2, tone: 'text-success bg-success-soft border-success/30',
    links: [
      { label: 'مركز الإحالات', href: '/admin/cut-club/referrals', icon: Share2,
        hint: 'برامج الإحالة، كود كل عميل، وشجرة الإحالة ومكافآتها' },
    ],
  },
  {
    title: 'العروض', icon: Megaphone, tone: 'text-brand bg-brand-soft border-brand/30',
    links: [
      { label: 'عروض الحجز والهدايا', href: '/admin/cut-club/offers', icon: Megaphone,
        hint: 'عروض بتظهر في الحجز أونلاين بسعر مشطوب والكاشير بيطبقها' },
      { label: 'CUT PASS', href: '/admin/cut-club/passes', icon: Ticket,
        hint: 'كروت زيارات مدفوعة مقدم، والفلوس اللي لسه زيارات ما اتستخدمتش' },
    ],
  },
  {
    title: 'رسايل الواتساب', icon: MessageCircle, tone: 'text-success bg-success-soft border-success/30',
    links: [
      { label: 'رسايل الواتساب', href: '/admin/cut-club/whatsapp', icon: MessageCircle,
        hint: 'افتح أو اقفل كل رسالة: الكوينز بعد الخدمة، صاحبك جه بكودك، رجع تاني، الإنجازات والمستوى' },
    ],
  },
];

/** Pages that exist but only show sample data and save nothing yet. Kept reachable, clearly labelled. */
const UNFINISHED: HubLink[] = [
  { label: 'مستويات الولاء', href: '/admin/cut-club/tiers', icon: Layers, hint: 'بيانات تجريبية' },
  { label: 'تحليلات الاقتصاد', href: '/admin/cut-club/analytics', icon: BarChart3, hint: 'بيانات تجريبية' },
  { label: 'سجل المعاملات', href: '/admin/cut-club/transactions', icon: ListOrdered, hint: 'بيانات تجريبية' },
  { label: 'الإعدادات', href: '/admin/cut-club/settings', icon: Settings, hint: 'مش بتحفظ' },
  { label: 'محرر الصناديق القديم', href: '/admin/cut-club/mystery-boxes', icon: Boxes, hint: 'استخدم صندوق المفاجأة بداله' },
];

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('ar-EG-u-nu-latn', { maximumFractionDigits: 0 }).format(Number(n) || 0);

async function readJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch { return null; }
}

export default function CutClubHubPage() {
  const [store, setStore] = useState<StoreStats | null>(null);
  const [members, setMembers] = useState<MemberStats | null>(null);
  const [points, setPoints] = useState<PointsStats | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const [s, m, p] = await Promise.all([
      readJson<{ ok: boolean; stats: StoreStats }>('/api/admin/store/stats'),
      readJson<{ ok: boolean; stats: MemberStats }>('/api/admin/cut-club/member-link?summary=1'),
      readJson<PointsStats>('/api/loyalty/stats'),
    ]);
    setStore(s?.ok ? s.stats : null);
    setMembers(m?.ok ? m.stats : null);
    setPoints(p && typeof p.totalPointsBalance !== 'undefined' ? p : null);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const pending = members?.review ?? 0;

  return (
    <div className="min-h-full bg-background text-foreground" dir="rtl">
      <PageHeader
        icon={Crown}
        title="CUT CLUB"
        description="كل إدارة برنامج الولاء من مكان واحد"
        actions={
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="border-border hover:bg-muted">
            <RefreshCw className={`ml-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            تحديث
          </Button>
        }
      />

      <div className="space-y-6 px-3 py-5 sm:px-6">
        {pending > 0 && (
          <Link href="/admin/cut-club/member-review?tab=review" data-testid="hub-review-banner"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-warning transition-colors hover:bg-warning/20">
            <span className="flex items-center gap-2 text-sm font-bold">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              {fmt(pending)} {pending === 1 ? 'عميل مستني' : 'عملاء مستنيين'} رقمهم عليه أكتر من ملف ومحتاج تختار الملف الصح
            </span>
            <span className="inline-flex items-center gap-1 text-sm font-bold">راجعهم دلوقتي <ArrowLeft className="h-4 w-4" /></span>
          </Link>
        )}

        {loading ? (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => <CardSkeleton key={i} />)}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard title="أعضاء الموقع" value={members ? fmt(members.all) : '—'} icon={Users}
              iconColor="text-chart-1" iconBgColor="bg-chart-1/10" />
            <Link href="/admin/cut-club/member-review?tab=review" className="block rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-warning">
              <StatCard title="مستنيين مراجعة" value={members ? fmt(members.review) : '—'} icon={UserCheck}
                iconColor="text-warning" iconBgColor="bg-warning/10" className={pending > 0 ? 'border-warning/50' : ''} />
            </Link>
            <StatCard title="كوينز عند العملاء" value={points ? fmt(points.totalPointsBalance) : '—'} icon={Coins}
              iconColor="text-chart-3" iconBgColor="bg-chart-3/10" />
            <StatCard icon={Store} iconColor="text-chart-5" iconBgColor="bg-chart-5/10"
              title={store && store.outOfStockItems > 0 ? `مكافآت شغالة (${fmt(store.outOfStockItems)} خلصت)` : 'مكافآت شغالة في المتجر'}
              value={store ? fmt(store.activeItems) : '—'} />
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {SECTIONS.map((section) => (
            <section key={section.title} aria-label={section.title}
              className="rounded-xl border border-border bg-card p-4">
              <h2 className="mb-3 flex items-center gap-2 text-base font-bold">
                <span className={`flex h-9 w-9 items-center justify-center rounded-lg border ${section.tone}`}>
                  <section.icon className="h-4 w-4" aria-hidden="true" />
                </span>
                {section.title}
              </h2>
              <ul className="space-y-2">
                {section.links.map((link) => (
                  <li key={link.href}>
                    <Link href={link.href}
                      className="group flex min-h-14 items-center gap-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 transition-colors hover:border-warning/40 hover:bg-muted/60">
                      <link.icon className="h-5 w-5 shrink-0 text-muted-foreground group-hover:text-warning" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                          {link.label}
                          {link.badge === 'review' && pending > 0 && (
                            <span className="rounded-full bg-warning px-2 text-[11px] font-bold leading-5 text-warning-foreground tabular-nums">{fmt(pending)}</span>
                          )}
                        </span>
                        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{link.hint}</span>
                      </span>
                      <ArrowLeft className="h-4 w-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <details className="rounded-xl border border-dashed border-border bg-card/40 px-4 py-2">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-muted-foreground">
            <Wrench className="h-4 w-4" aria-hidden="true" />
            صفحات لسه تحت البناء
          </summary>
          <p className="pb-3 text-xs leading-6 text-muted-foreground">الصفحات دي بتعرض أرقام تجريبية ومش بتحفظ أي تغيير، فمتعتمدش عليها في الشغل.</p>
          <div className="flex flex-wrap gap-2 pb-3">
            {UNFINISHED.map((link) => (
              <Link key={link.href} href={link.href}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border px-3 text-xs text-muted-foreground hover:text-foreground">
                <link.icon className="h-4 w-4" aria-hidden="true" />
                {link.label}
                <span className="text-[11px] opacity-70">({link.hint})</span>
              </Link>
            ))}
          </div>
        </details>
      </div>
    </div>
  );
}
