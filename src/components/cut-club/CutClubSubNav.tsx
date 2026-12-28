'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Crown, Gift, GraduationCap, Megaphone, MessageCircle, Share2, Star, Store, Ticket, UserCheck } from 'lucide-react';

/** Every CUT CLUB admin area, in the order staff use them. Shared by the hub and the sub-nav. */
export const CUT_CLUB_AREAS = [
  { href: '/admin/cut-club', label: 'الرئيسية', icon: Crown, exact: true },
  { href: '/admin/cut-club/member-review', label: 'العضويات', icon: UserCheck, also: ['/admin/cut-club/member-support'] },
  { href: '/admin/cut-club/points', label: 'النقاط والمستويات', icon: Star },
  { href: '/admin/cut-club/store', label: 'المتجر', icon: Store, also: ['/admin/cut-club/inventory'] },
  { href: '/admin/cut-club/mystery-box', label: 'صندوق المفاجأة', icon: Gift },
  { href: '/admin/cut-club/referrals', label: 'الإحالات', icon: Share2 },
  { href: '/admin/cut-club/offers', label: 'العروض', icon: Megaphone },
  { href: '/admin/cut-club/passes', label: 'CUT PASS', icon: Ticket },
  { href: '/admin/cut-club/whatsapp', label: 'رسايل الواتساب', icon: MessageCircle },
  { href: '/admin/cut-club/schools', label: 'المدارس والجامعات', icon: GraduationCap },
] as const;

const under = (path: string, href: string) => path === href || path.startsWith(href + '/');

export function isAreaActive(path: string, area: (typeof CUT_CLUB_AREAS)[number]): boolean {
  if ('exact' in area && area.exact) return path === area.href;
  if (under(path, area.href)) return true;
  return 'also' in area && area.also.some((h) => under(path, h));
}

/** Pending member reviews, for the badge. Silent when the count can't be read. */
export function usePendingReviews(): number | null {
  const [pending, setPending] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/admin/cut-club/member-link?summary=1', { cache: 'no-store', signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.ok && typeof d.stats?.review === 'number') setPending(d.stats.review); })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return pending;
}

export default function CutClubSubNav() {
  const pathname = (usePathname() || '').replace(/\/+$/, '');
  const pending = usePendingReviews();
  return (
    <nav aria-label="أقسام CUT CLUB" dir="rtl"
      className="mb-3 -mx-1 flex shrink-0 gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
      {CUT_CLUB_AREAS.map((area) => {
        const active = isAreaActive(pathname, area);
        const Icon = area.icon;
        return (
          <Link key={area.href} href={area.href} aria-current={active ? 'page' : undefined}
            className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors ${
              active
                ? 'border-warning/50 bg-warning-soft text-warning'
                : 'border-border bg-card text-muted-foreground hover:border-warning/40 hover:text-foreground'
            }`}>
            <Icon className="h-4 w-4" aria-hidden="true" />
            {area.label}
            {area.href.endsWith('member-review') && pending ? (
              <span className="rounded-full bg-warning px-1.5 text-[11px] font-bold leading-5 text-warning-foreground tabular-nums"
                aria-label={`${pending} مستني مراجعة`}>{pending}</span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
