/**
 * Fetch that always settles: a stalled connection must never leave a
 * loading state (disabled refresh button, skeleton, dialog spinner)
 * stuck for minutes. Callers clear loading in `finally`; this bounds
 * how long that finally can be delayed.
 *
 * The deadline covers the response *body* as well as the headers:
 * `fetch()` resolves as soon as headers arrive, so clearing the timer
 * there left `res.json()` unbounded — a body that stalls mid-stream
 * (deploy window, proxy hang) kept the caller's `finally` from ever
 * running and the loading state stuck (bookings header, PR #639).
 * The timer therefore stays armed until it fires; aborting after the
 * body was fully read is a no-op. Callers must read the body promptly
 * (all current callers `res.json()` immediately); a body first read
 * after the deadline rejects with AbortError.
 */
export const FETCH_TIMEOUT_MS = 15000;

/**
 * Opt-in error reporting: pass `reportErrorToast` (Arabic message, or true
 * for the default) ONLY where a network/timeout failure would otherwise be
 * silent. Callers that already render the error inline must not opt in —
 * that would double-report. HTTP error statuses are never reported here:
 * the caller owns the server's message. Caller-initiated aborts are not
 * reported either. The toast itself is rendered by OperationalToastProvider
 * (mounted in AuthenticatedAppShell, above bottom bar/keyboard, deduped);
 * this module stays framework-free and just dispatches the event.
 */
export type FetchWithTimeoutInit = RequestInit & {
  reportErrorToast?: boolean | string;
};

const DEFAULT_ERROR_TOAST = 'تعذر الاتصال بالخادم — تحقق من الشبكة وحاول مجددًا';
const TIMEOUT_ERROR_TOAST = 'انتهت مهلة الاتصال — تحقق من الشبكة وحاول مجددًا';
// Must match OPERATIONAL_ERROR_TOAST_EVENT in
// src/components/session/OperationalToast.tsx (kept as a literal so this
// lib module does not import React components).
const ERROR_TOAST_EVENT = 'operational-error-toast';

function reportErrorToast(report: boolean | string, timedOut: boolean) {
  if (typeof window === 'undefined') return;
  const message =
    typeof report === 'string' && report.trim()
      ? report
      : timedOut
        ? TIMEOUT_ERROR_TOAST
        : DEFAULT_ERROR_TOAST;
  window.dispatchEvent(new CustomEvent(ERROR_TOAST_EVENT, { detail: { message } }));
}

export async function fetchWithTimeout(
  input: string,
  init: FetchWithTimeoutInit = {},
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<Response> {
  const { reportErrorToast: report, ...requestInit } = init;
  const controller = new AbortController();
  // Respect a caller-provided signal as well as our timeout.
  const callerSignal = requestInit.signal;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort();
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }, timeoutMs);
  try {
    // Deliberately NOT clearing the timer on resolve: the deadline
    // must also bound the caller's body read (res.json()), which
    // happens after this promise resolves. See header comment.
    return await fetch(input, { ...requestInit, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
    // Report only real failures the caller opted into: not caller aborts.
    if (report && !callerSignal?.aborted) {
      reportErrorToast(report, isTimeoutError(err));
    }
    throw err;
  }
}

export function isTimeoutError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}
