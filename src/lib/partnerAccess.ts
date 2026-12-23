import type { UserAccess } from '@/lib/permissions-types';

export const PARTNER_ROLE_KEY = 'partner';
export const PARTNERS_REPORT_PAGE_PATH = '/admin/reports/partners';
export const PARTNERS_REPORT_PAGE_KEY = 'reports.partners';

export const STAFF_LAYOUT_ROLE_KEYS = ['admin', 'super_admin', 'manager'] as const;

export function isStaffLayoutUser(roles: string[]): boolean {
  return roles.some((role) => STAFF_LAYOUT_ROLE_KEYS.includes(role as typeof STAFF_LAYOUT_ROLE_KEYS[number]));
}

export function isPartnerOnlyUser(roles: string[]): boolean {
  return roles.includes(PARTNER_ROLE_KEY) && !isStaffLayoutUser(roles);
}

export function isDailyManager(roles: string[]): boolean {
  return roles.includes('manager') && roles.some(role => role === 'admin' || role === 'super_admin');
}

/**
 * Where a user lands after login.
 *
 * The POS is the cashier's screen, so it stays the default only for people who may open it. When the
 * caller passes the pages the user can actually see, anyone else (viewer, accountant, a partner with
 * a staff role) lands on the first screen they are allowed to open instead of bouncing off the POS.
 */
export function getDefaultLandingPath(
  access: Pick<UserAccess, 'roles' | 'isSuperAdmin'> & { allowedPagePaths?: string[] },
): string {
  if (isDailyManager(access.roles)) return '/manager';
  if (isPartnerOnlyUser(access.roles)) {
    return PARTNERS_REPORT_PAGE_PATH;
  }
  const allowed = access.allowedPagePaths;
  if (!allowed || allowed.length === 0) return '/income/pos';
  const normalized = new Set(allowed.map(normalizePagePath));
  if (normalized.has('/income/pos')) return '/income/pos';
  const preferred = ['/sales/today', '/operations', '/reports/monthly', '/admin/reports/partners'];
  for (const path of preferred) {
    if (normalized.has(path)) return path;
  }
  const first = allowed.find((path) => path.startsWith('/') && !path.includes('?'));
  return first ? normalizePagePath(first) : '/income/pos';
}

export function shouldSkipShiftPrompt(roles: string[]): boolean {
  return isDailyManager(roles) || isPartnerOnlyUser(roles);
}

export function normalizePagePath(path: string): string {
  return path.split('?')[0].replace(/\/$/, '') || '/';
}

export function canPartnerAccessPath(path: string): boolean {
  return normalizePagePath(path) === normalizePagePath(PARTNERS_REPORT_PAGE_PATH);
}
