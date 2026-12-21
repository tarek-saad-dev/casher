"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { CheckCircle2, Info, TriangleAlert, XCircle, XIcon } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * One toast system for the whole app (DRVO UI kit). Replaces the per-page
 * `addToast` copies over time. Messages are announced to screen readers;
 * errors stay until dismissed or a longer timeout, so cashiers can read them.
 *
 *   const { toast } = useToast()
 *   toast({ tone: 'success', title: 'تم حفظ الفاتورة' })
 *
 * Placement: above the mobile bottom bar (--app-bottom-bar-height) and the
 * on-screen keyboard (visualViewport tracking, so iOS Safari — where dvh
 * does not shrink for the keyboard — is covered too). Identical toasts
 * refresh their timer instead of stacking; hovering/focusing a toast
 * restarts its countdown so it can be read.
 */
export type ToastTone = "success" | "error" | "warning" | "info"

export interface ToastOptions {
  title: string
  description?: string
  tone?: ToastTone
  /** Milliseconds; defaults to 4s (8s for errors). 0 keeps it until closed. */
  duration?: number
}

interface ToastItem extends Required<Pick<ToastOptions, "title" | "tone">> {
  id: number
  description?: string
  durationMs: number
  leaving?: boolean
}

interface ToastApi {
  toast: (options: ToastOptions) => number
  dismiss: (id: number) => void
}

const noop: ToastApi = { toast: () => 0, dismiss: () => {} }
const ToastContext = React.createContext<ToastApi>(noop)

const TONE_STYLE: Record<ToastTone, { box: string; icon: React.ReactNode }> = {
  success: { box: "border-success/30", icon: <CheckCircle2 className="size-5 text-success" aria-hidden /> },
  error: { box: "border-destructive/40", icon: <XCircle className="size-5 text-destructive" aria-hidden /> },
  warning: { box: "border-warning/40", icon: <TriangleAlert className="size-5 text-warning" aria-hidden /> },
  info: { box: "border-info/30", icon: <Info className="size-5 text-info" aria-hidden /> },
}

const MAX_VISIBLE = 4
const EXIT_MS = 150

/** Px of the layout viewport covered by the on-screen keyboard. */
export function keyboardInsetFromViewport(
  innerHeight: number,
  viewportHeight: number,
  viewportOffsetTop: number,
): number {
  const inset = innerHeight - viewportHeight - viewportOffsetTop
  // Ignore browser-chrome wobble; a real keyboard is far taller.
  return inset > 80 ? Math.round(inset) : 0
}

/** Live keyboard inset (0 when closed) for fixed bottom UI. */
export function useKeyboardInset(): number {
  const [inset, setInset] = React.useState(0)
  React.useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = () =>
      setInset(keyboardInsetFromViewport(window.innerHeight, vv.height, vv.offsetTop))
    update()
    vv.addEventListener("resize", update)
    vv.addEventListener("scroll", update)
    return () => {
      vv.removeEventListener("resize", update)
      vv.removeEventListener("scroll", update)
    }
  }, [])
  return inset
}

/** Bottom offset for a toast region: above bottom bar, or above keyboard. */
export function toastBottomStyle(keyboardInset: number): React.CSSProperties {
  return {
    bottom:
      keyboardInset > 0
        ? `calc(${keyboardInset}px + 0.75rem)`
        : "calc(1rem + var(--app-bottom-bar-height) + var(--app-safe-area-bottom) + var(--app-keyboard-inset))",
  }
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([])
  const itemsRef = React.useRef<ToastItem[]>([])
  const nextId = React.useRef(1)
  const timers = React.useRef(new Map<number, number>())
  const keyboardInset = useKeyboardInset()

  const setItemsBoth = React.useCallback((next: ToastItem[]) => {
    itemsRef.current = next
    setItems(next)
  }, [])

  const clearTimer = React.useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer) window.clearTimeout(timer)
    timers.current.delete(id)
  }, [])

  const remove = React.useCallback(
    (id: number) => {
      clearTimer(id)
      setItemsBoth(itemsRef.current.filter((t) => t.id !== id))
    },
    [clearTimer, setItemsBoth],
  )

  const dismiss = React.useCallback(
    (id: number) => {
      const item = itemsRef.current.find((t) => t.id === id)
      if (!item || item.leaving) return
      clearTimer(id)
      setItemsBoth(
        itemsRef.current.map((t) => (t.id === id ? { ...t, leaving: true } : t)),
      )
      timers.current.set(id, window.setTimeout(() => remove(id), EXIT_MS))
    },
    [clearTimer, remove, setItemsBoth],
  )

  const armTimer = React.useCallback(
    (item: ToastItem) => {
      clearTimer(item.id)
      if (item.durationMs > 0) {
        timers.current.set(
          item.id,
          window.setTimeout(() => dismiss(item.id), item.durationMs),
        )
      }
    },
    [clearTimer, dismiss],
  )

  const toast = React.useCallback(
    ({ title, description, tone = "info", duration }: ToastOptions) => {
      const durationMs = duration ?? (tone === "error" ? 8000 : 4000)
      const existing = itemsRef.current.find(
        (t) =>
          !t.leaving &&
          t.title === title &&
          t.tone === tone &&
          t.description === description,
      )
      if (existing) {
        const refreshed = { ...existing, durationMs }
        setItemsBoth(
          itemsRef.current.map((t) => (t.id === existing.id ? refreshed : t)),
        )
        armTimer(refreshed)
        return existing.id
      }
      const item: ToastItem = {
        id: nextId.current++,
        title,
        description,
        tone,
        durationMs,
      }
      const next = [...itemsRef.current, item]
      // Evicted toasts lose their timers too (no orphan timeouts).
      next.slice(0, Math.max(0, next.length - MAX_VISIBLE)).forEach((t) => {
        if (t.id !== item.id) clearTimer(t.id)
      })
      setItemsBoth(next.slice(-MAX_VISIBLE))
      armTimer(item)
      return item.id
    },
    [armTimer, clearTimer, setItemsBoth],
  )

  React.useEffect(() => {
    const map = timers.current
    return () => map.forEach((t) => window.clearTimeout(t))
  }, [])

  const api = React.useMemo(() => ({ toast, dismiss }), [toast, dismiss])

  const [mounted, setMounted] = React.useState(false)
  React.useEffect(() => setMounted(true), [])

  // Portalled to <body> so dialogs, drawers and transformed parents never hide it.
  const region = (
      <div
        aria-live="polite"
        role="status"
        dir="rtl"
        style={toastBottomStyle(keyboardInset)}
        className="pointer-events-none fixed start-[calc(1rem+var(--app-safe-area-left))] z-[13000] flex w-[min(24rem,calc(100vw-2rem-var(--app-safe-area-left)-var(--app-safe-area-right)))] flex-col gap-2 transition-[bottom] duration-200 ease-out motion-reduce:transition-none"
      >
        {items.map((t) => (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : undefined}
            onMouseEnter={() => {
              // Fine pointers only: a touch tap would stick the toast.
              if (window.matchMedia("(hover: hover)").matches) clearTimer(t.id)
            }}
            onMouseLeave={() => {
              if (!t.leaving) armTimer(t)
            }}
            onFocus={() => clearTimer(t.id)}
            onBlur={() => {
              if (!t.leaving) armTimer(t)
            }}
            className={cn(
              "pointer-events-auto flex items-start gap-3 rounded-xl border bg-card p-3 text-sm text-foreground shadow-lg duration-200 ease-out",
              t.leaving
                ? "animate-out fade-out-0 slide-out-to-bottom-2 fill-mode-forwards duration-150"
                : "animate-in fade-in-0 slide-in-from-bottom-2",
              TONE_STYLE[t.tone].box,
            )}
          >
            {TONE_STYLE[t.tone].icon}
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{t.title}</p>
              {t.description ? <p className="mt-0.5 text-muted-foreground">{t.description}</p> : null}
            </div>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              className="flex size-10 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,transform] duration-100 hover:bg-surface-muted hover:text-foreground active:scale-95 motion-reduce:active:scale-100"
            >
              <XIcon className="size-4" aria-hidden />
              <span className="sr-only">إغلاق</span>
            </button>
          </div>
        ))}
      </div>
  )

  return (
    <ToastContext.Provider value={api}>
      {children}
      {mounted ? createPortal(region, document.body) : null}
    </ToastContext.Provider>
  )
}

/** Safe outside the provider (no-op), so shared components can always call it. */
export function useToast(): ToastApi {
  return React.useContext(ToastContext)
}
