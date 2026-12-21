'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, X, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { toastBottomStyle, useKeyboardInset } from '@/components/ui/toast';

export type OperationalToastVariant = 'success' | 'error';

type ToastItem = {
  id: number;
  message: string;
  variant: OperationalToastVariant;
  leaving?: boolean;
};

type OperationalToastContextValue = {
  showToast: (message: string) => void;
  showErrorToast: (message: string) => void;
};

const OperationalToastContext = createContext<OperationalToastContextValue>({
  showToast: () => {},
  showErrorToast: () => {},
});

/**
 * Window event that non-React code (fetchWithTimeout opt-in) uses to ask
 * the mounted provider for an error toast. Detail: { message: string }.
 */
export const OPERATIONAL_ERROR_TOAST_EVENT = 'operational-error-toast';

export function useOperationalToast() {
  return useContext(OperationalToastContext);
}

const MAX_VISIBLE = 3;
const DURATION_MS = 4000;
const ERROR_DURATION_MS = 8000;
const EXIT_MS = 150;

/**
 * Session/operations toast. Same placement contract as ui/toast: above the
 * mobile bottom bar and the on-screen keyboard, identical messages refresh
 * instead of stacking, exit is animated instead of vanishing.
 *
 * Two variants: success (showToast) and error (showErrorToast, assertive,
 * stays longer). Errors that already render inline on a page must NOT also
 * toast — callers opt in only where the failure would otherwise be silent
 * (see fetchWithTimeout's reportErrorToast).
 */
export function OperationalToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastsRef = useRef<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());
  const [mounted, setMounted] = useState(false);
  const keyboardInset = useKeyboardInset();

  useEffect(() => {
    setMounted(true);
    const map = timers.current;
    return () => map.forEach((t) => window.clearTimeout(t));
  }, []);

  const setBoth = useCallback((next: ToastItem[]) => {
    toastsRef.current = next;
    setToasts(next);
  }, []);

  const clearTimer = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) window.clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      const item = toastsRef.current.find((t) => t.id === id);
      if (!item || item.leaving) return;
      clearTimer(id);
      setBoth(toastsRef.current.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
      timers.current.set(
        id,
        window.setTimeout(() => {
          clearTimer(id);
          setBoth(toastsRef.current.filter((t) => t.id !== id));
        }, EXIT_MS),
      );
    },
    [clearTimer, setBoth],
  );

  const armTimer = useCallback(
    (id: number, variant: OperationalToastVariant) => {
      clearTimer(id);
      timers.current.set(
        id,
        window.setTimeout(
          () => dismiss(id),
          variant === 'error' ? ERROR_DURATION_MS : DURATION_MS,
        ),
      );
    },
    [clearTimer, dismiss],
  );

  const push = useCallback(
    (message: string, variant: OperationalToastVariant) => {
      const text = message.trim();
      if (!text) return;
      // Dedupe: identical variant+message refreshes instead of stacking,
      // so a polling/retry loop cannot flood the screen.
      const existing = toastsRef.current.find(
        (t) => !t.leaving && t.variant === variant && t.message === text,
      );
      if (existing) {
        armTimer(existing.id, variant);
        return;
      }
      const item: ToastItem = { id: nextId.current++, message: text, variant };
      const next = [...toastsRef.current, item];
      next
        .slice(0, Math.max(0, next.length - MAX_VISIBLE))
        .forEach((t) => clearTimer(t.id));
      setBoth(next.slice(-MAX_VISIBLE));
      armTimer(item.id, variant);
    },
    [armTimer, clearTimer, setBoth],
  );

  const showToast = useCallback((message: string) => push(message, 'success'), [push]);
  const showErrorToast = useCallback((message: string) => push(message, 'error'), [push]);

  // Bridge for non-React callers (fetchWithTimeout opt-in reporting).
  useEffect(() => {
    const onErrorToast = (event: Event) => {
      const message = (event as CustomEvent<{ message?: unknown }>).detail?.message;
      if (typeof message === 'string') showErrorToast(message);
    };
    window.addEventListener(OPERATIONAL_ERROR_TOAST_EVENT, onErrorToast);
    return () => window.removeEventListener(OPERATIONAL_ERROR_TOAST_EVENT, onErrorToast);
  }, [showErrorToast]);

  const value = useMemo(() => ({ showToast, showErrorToast }), [showToast, showErrorToast]);

  return (
    <OperationalToastContext.Provider value={value}>
      {children}
      {mounted && typeof document !== 'undefined'
        ? createPortal(
            <div
              aria-live="polite"
              style={toastBottomStyle(keyboardInset)}
              className="pointer-events-none fixed left-1/2 z-[13000] flex w-[min(22rem,calc(100vw-1.5rem-var(--app-safe-area-left)-var(--app-safe-area-right)))] -translate-x-1/2 flex-col gap-2 transition-[bottom] duration-200 ease-out motion-reduce:transition-none"
              dir="rtl"
            >
              {toasts.map((t) => (
                <div
                  key={t.id}
                  role={t.variant === 'error' ? 'alert' : 'status'}
                  className={cn(
                    'pointer-events-auto flex items-start gap-2 rounded-xl border',
                    t.variant === 'error' ? 'border-destructive/40' : 'border-success/30',
                    'bg-background/95 px-3 py-2.5 text-sm shadow-lg backdrop-blur-md duration-200 ease-out',
                    t.leaving
                      ? 'animate-out fade-out-0 slide-out-to-bottom-2 fill-mode-forwards duration-150'
                      : 'animate-in fade-in-0 slide-in-from-bottom-2',
                  )}
                >
                  {t.variant === 'error' ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
                  ) : (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                  )}
                  <p className="min-w-0 flex-1 leading-snug text-foreground">{t.message}</p>
                  <button
                    type="button"
                    aria-label="إغلاق"
                    className="-me-1.5 -mt-1.5 flex size-10 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,transform] duration-100 hover:bg-muted hover:text-foreground active:scale-95 motion-reduce:active:scale-100"
                    onClick={() => dismiss(t.id)}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </OperationalToastContext.Provider>
  );
}
