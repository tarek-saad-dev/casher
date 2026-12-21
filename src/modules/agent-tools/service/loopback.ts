/**
 * One GET against the app's own route, over loopback.
 *
 * The tool catalog wraps real route handlers. Calling them in-process would work for a browser
 * request, where `cookies()` already resolves the caller's session, but a service call arrives with
 * no session of its own. A loopback request gives the route a genuine request context, so its own
 * checks see the identity we minted for this call and nothing about the bridge.
 *
 * `127.0.0.1` and not the public origin: the hop never leaves the box and never crosses nginx.
 */
import 'server-only';

export type LoopbackRequest = {
  /** Base origin, e.g. `http://127.0.0.1:3000`. */
  readonly origin: string;
  /** Route path, e.g. `/api/sales/today`. */
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  /** `Cookie` header value carrying the minted session. */
  readonly cookie: string;
  readonly requestId: string | null;
  /** Token label, so the route's own logs can tell a service call from a browser one. */
  readonly caller: string;
  /** `GET` for reads, `POST` for writes. */
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** JSON body for a `POST`. */
  readonly body?: unknown;
  readonly timeoutMs?: number;
};

export type LoopbackResponse = { readonly status: number; readonly data: unknown };

export type LoopbackFetch = (url: string, init: RequestInit) => Promise<Response>;

export async function invokeRouteOverLoopback(
  request: LoopbackRequest,
  fetchImpl: LoopbackFetch = fetch as LoopbackFetch,
): Promise<LoopbackResponse> {
  const url = new URL(request.path, request.origin);
  for (const [key, value] of Object.entries(request.query)) url.searchParams.set(key, value);

  const headers = new Headers({
    accept: 'application/json',
    cookie: request.cookie,
    'x-agent-service-caller': request.caller,
  });
  if (request.requestId) headers.set('x-request-id', request.requestId);

  const method = request.method ?? 'GET';
  if (method !== 'GET') headers.set('content-type', 'application/json');
  const response = await fetchImpl(url.toString(), {
    method,
    headers,
    ...(method !== 'GET' ? { body: JSON.stringify(request.body ?? {}) } : {}),
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(request.timeoutMs ?? 15000),
  });

  const contentType = response.headers.get('content-type') ?? '';
  let data: unknown = null;
  try {
    data = contentType.includes('json') ? await response.json() : await response.text();
  } catch {
    data = null;
  }
  return { status: response.status, data };
}
