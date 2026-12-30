/**
 * Pure proxy public-route matcher — testable without Next.js request objects.
 * Defense-in-depth only; route handlers remain authoritative.
 */

/** Exact path matches (no prefix). */
export const PUBLIC_EXACT_ROUTES = [
  '/login',
  // Employee portal has its own signed employee cookie and per-route authentication.
  '/employee-portal',
  // DRVO public marketing + self-service trial signup pages.
  '/drvo',
  '/start',
  '/api/auth/login',
  // Session probe / logout — handler returns empty session or clears cookie; must reach node.
  '/api/auth/session',
  '/api/operations/bootstrap',
  // Permissions probe from root layout — handler returns 401 when unauthenticated.
  '/api/permissions/my-access',
  // Public bilingual services catalog (CORS-enabled; used by external price pages).
  '/api/services/catalog',
  // Retired public client website routes (cutsaloon.com via nginx) — narrow exact paths only.
  // Both handlers return 403 without opening the database; kept here so the website gets that
  // JSON answer instead of a login redirect.
  '/api/client/lookup',
  '/api/client/update',
  // Uptime/readiness probes — no session, no tenant data, no infrastructure metadata.
  '/api/health/live',
  '/api/health/ready',
] as const;

/**
 * Prefix matches. Intentionally excludes `/api/admin/` and generic `/api/`.
 * Public booking lives under `/api/public/`.
 */
export const PUBLIC_PREFIX_ROUTES = [
  '/employee-portal/',
  '/api/employee-portal/',
  '/api/public/',
  // DRVOWA machine-to-machine connector. The route handler enforces its own
  // per-integration Bearer token, so it must be allowed through the edge proxy
  // without a browser session cookie.
  '/api/integrations/drvowa/v1/',
  // DRVO-019 hosted tenant booking page (/book/[branchCode]); page 404s unless the tenant has `booking`.
  '/book/',
] as const;

/**
 * Machine/cron endpoints: allowed through the edge without a session cookie
 * only when Bearer authentication succeeds (see isCronBearerAuthorized).
 */
export const CRON_BEARER_PREFIX_ROUTES = [
  '/api/cron/',
  '/api/admin/hr/nightly-close',
  '/api/admin/attendance/auto-absence/run',
  '/api/admin/hr/late-deduction/alerts/run',
  '/api/payroll/daily/auto-generate',
  '/api/internal/operations/business-day/reconcile',
  '/api/internal/messaging/inbox',
  '/api/internal/messaging/conversations',
] as const;

/**
 * Service-token routes (Instinct read bridge): allowed through the edge without a session cookie
 * when a Bearer token is present. The route handler is authoritative: it verifies the scoped
 * service token and refuses anything else, so the edge gate here is only a shape check.
 */
/** Fixed member readiness uses the existing BFF Bearer at the node handler, no session bypass for sibling paths. */
export const SERVICE_TOKEN_EXACT_ROUTES = ['/api/internal/member-booking/readiness','/api/internal/member-booking/reschedule-readiness','/api/internal/member-booking/reschedule-schema-facts'] as const;
export const SERVICE_TOKEN_PREFIX_ROUTES = [
  '/api/agent/service/',
] as const;

/**
 * Tenant channel webhooks: allowed through the edge without a session cookie when a Bearer
 * token is present. The route handler is authoritative: it resolves the token hash to exactly
 * one active TenantMessagingChannel and rejects anything else.
 */
export const WHATSAPP_INBOX_WEBHOOK_PREFIX_ROUTES = [
  '/api/internal/messaging/inbox/whatsapp',
  '/api/internal/messaging/outbound-observed/whatsapp',
] as const;

export function isStaticOrNextAsset(pathname: string): boolean {
  // API routes are never assets, even when a dynamic segment contains a dot.
  if (pathname === '/api' || pathname.startsWith('/api/')) return false;
  return (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon') ||
    pathname.includes('.')
  );
}

export function isPublicExactRoute(pathname: string): boolean {
  return (PUBLIC_EXACT_ROUTES as readonly string[]).includes(pathname);
}

export function isPublicPrefixRoute(pathname: string): boolean {
  return (PUBLIC_PREFIX_ROUTES as readonly string[]).some((p) =>
    pathname.startsWith(p),
  );
}

/** True when path is allowlisted as anonymous (not cron-gated). */
export function isAnonymousPublicPath(pathname: string): boolean {
  return isPublicExactRoute(pathname) || isPublicPrefixRoute(pathname);
}

/** Segment-aware prefix: `/a/b` matches `/a/b` and `/a/b/...`, never `/a/bc`. */
function matchesRoutePrefix(pathname: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return pathname.startsWith(prefix);
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** True when path may skip session cookie if Bearer cron auth succeeds. */
export function isCronBearerPath(pathname: string): boolean {
  if (isWhatsAppInboxWebhookPath(pathname)) return false;
  return (CRON_BEARER_PREFIX_ROUTES as readonly string[]).some((p) =>
    matchesRoutePrefix(pathname, p),
  );
}

export function isServiceTokenPath(pathname: string): boolean {
  return (SERVICE_TOKEN_EXACT_ROUTES as readonly string[]).includes(pathname) || (SERVICE_TOKEN_PREFIX_ROUTES as readonly string[]).some((p) =>
    matchesRoutePrefix(pathname, p),
  );
}

export function isWhatsAppInboxWebhookPath(pathname: string): boolean {
  return (WHATSAPP_INBOX_WEBHOOK_PREFIX_ROUTES as readonly string[]).some((p) =>
    matchesRoutePrefix(pathname, p),
  );
}

/** Edge pre-gate for tenant channel webhooks: a non-empty Bearer token must be presented. */
export function hasWebhookBearerToken(authorizationHeader: string | null): boolean {
  return extractBearerToken(authorizationHeader) !== null;
}

/**
 * Pre-DRVO-018 single-token check (WHATSAPP_INBOX_WEBHOOK_TOKEN). Request paths no longer use it;
 * tenant channels authenticate by token hash. Kept for the channel-binding operator preflight.
 */
export function isWhatsAppInboxWebhookAuthorized(
  authorizationHeader: string | null,
  env: { WHATSAPP_INBOX_WEBHOOK_TOKEN?: string; NODE_ENV?: string } = process.env,
): boolean {
  const token = extractBearerToken(authorizationHeader);
  if (!token) return false;
  const secret = String(env.WHATSAPP_INBOX_WEBHOOK_TOKEN ?? '').trim();
  if (secret) return token === secret;
  if (env.NODE_ENV === 'production') return false;
  return token === 'dev';
}

/**
 * Classify whether the proxy should let the request through without a session.
 * Cron paths require Bearer when there is no session cookie (checked by caller).
 */
export function classifyProxyAuth(pathname: string): {
  kind:
    | 'static'
    | 'anonymous_public'
    | 'cron_bearer'
    | 'whatsapp_inbox_webhook'
    | 'service_token'
    | 'session_required';
} {
  if (isStaticOrNextAsset(pathname)) return { kind: 'static' };
  if (isAnonymousPublicPath(pathname)) return { kind: 'anonymous_public' };
  if (isWhatsAppInboxWebhookPath(pathname)) return { kind: 'whatsapp_inbox_webhook' };
  if (isServiceTokenPath(pathname)) return { kind: 'service_token' };
  if (isCronBearerPath(pathname)) return { kind: 'cron_bearer' };
  return { kind: 'session_required' };
}

/** Reject accidental broad admin exposure. */
export function isAdminApiPath(pathname: string): boolean {
  return pathname === '/api/admin' || pathname.startsWith('/api/admin/');
}

export function extractBearerToken(authorizationHeader: string | null): string {
  const authHeader = authorizationHeader ?? '';
  if (authHeader.startsWith('Bearer ')) return authHeader.slice(7);
  return authHeader;
}

/**
 * Cron bearer check. Production requires CRON_SECRET to be set.
 * Development may accept literal "dev" only when CRON_SECRET is unset.
 */
export function isCronBearerAuthorized(
  authorizationHeader: string | null,
  env: { CRON_SECRET?: string; NODE_ENV?: string } = process.env,
): boolean {
  const token = extractBearerToken(authorizationHeader);
  if (!token) return false;
  const secret = env.CRON_SECRET;
  if (secret) return token === secret;
  if (env.NODE_ENV === 'production') return false;
  return token === 'dev';
}
