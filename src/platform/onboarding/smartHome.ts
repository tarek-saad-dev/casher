import type { buildSelfServiceJourney } from './selfServiceJourney';

export type HomeJourney = ReturnType<typeof buildSelfServiceJourney>;
export type HomeAction = { title: string; description: string; href: string };
export const HOME_APPS = [
  { code: 'pos', title: 'الكاشير', description: 'سجل مبيعاتك وفواتيرك', href: '/income/pos' },
  { code: 'booking', title: 'الحجوزات', description: 'راجع مواعيد العملاء', href: '/bookings' },
  { code: 'queue', title: 'طابور العملاء', description: 'تابع الانتظار والخدمة', href: '/queue/live' },
  { code: 'attendance', title: 'الحضور', description: 'تابع حضور فريقك', href: '/admin/hr' },
  { code: 'payroll', title: 'المرتبات', description: 'إدارة مستحقات الفريق', href: '/admin/hr' },
  { code: 'treasury', title: 'الخزنة', description: 'تابع حركة الخزنة', href: '/treasury/daily' },
  { code: 'reports', title: 'التقارير', description: 'راجع أداء نشاطك', href: '/reports/monthly' },
  { code: 'inventory', title: 'المخزون', description: 'راجع المنتجات والكميات', href: '/admin/inventory' },
] as const;

export function getHomeApps(installed: readonly string[], canSeePage: (href: string) => boolean) {
  return HOME_APPS.filter(app => installed.includes(app.code) && canSeePage(app.href));
}

export function getHomeAction(
  journey: HomeJourney, installed: readonly string[],
  operational: { loading: boolean; stale: boolean; hasActiveDay: boolean; hasActiveShift: boolean },
  canSeePage: (href: string) => boolean,
): HomeAction {
  const incomplete = journey.steps.find(step => ['branch', 'services', 'team'].includes(step.id) && !step.complete);
  if (incomplete) return { title: incomplete.title, description: incomplete.description, href: incomplete.href };
  if (operational.loading || operational.stale) return { title: 'راجع حالة التشغيل', description: 'تأكد من حالة يوم العمل والوردية قبل بدء البيع.', href: '/setup/launch' };
  if (!operational.hasActiveDay || !operational.hasActiveShift) return { title: 'جهّز يوم العمل والوردية', description: 'راجع الفرع الحالي وافتح ورديتك قبل تسجيل المبيعات.', href: '/setup/launch' };
  if (!journey.ready) return { title: 'راجع باقي التجهيز', description: 'راجع حالة التجهيز قبل بدء العمل.', href: '/setup/finish' };
  if (installed.includes('pos') && canSeePage('/income/pos')) return {
    title: journey.firstSaleStatus === 'pending' ? 'سجّل أول فاتورة حقيقية' : 'افتح الكاشير',
    description: 'انتقل إلى نقطة البيع لتسجيل عملية بنفسك.', href: '/income/pos',
  };
  const app = getHomeApps(installed, canSeePage)[0];
  if (app) return { title: app.title, description: app.description, href: app.href };
  return { title: 'راجع تطبيقاتك وإعداداتك', description: 'لا توجد أداة تشغيل متاحة لحسابك حاليًا.', href: '/setup/operating' };
}
