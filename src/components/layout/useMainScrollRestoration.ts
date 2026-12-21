'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * Scroll management for the app shell's inner `<main>` scroller.
 *
 * The page itself never scrolls (100dvh shell, overflow hidden), so
 * Next.js / the browser only ever reset *window* scroll — the inner
 * `<main>` kept whatever scrollTop the previous page left behind, so a
 * fresh navigation could land mid-page, and back/forward restored
 * nothing. This hook gives `<main>` the behaviour users expect:
 *
 * - New navigation (push/replace to a different pathname): scroll to top,
 *   unless the URL carries a hash target.
 * - Back/forward (popstate): restore the scrollTop that page had when
 *   it was left (kept in a module-level map so it survives shell
 *   remounts, e.g. partner/manager shell switches).
 * - Same-pathname query changes (tabs/filters using `scroll: false`)
 *   are untouched: the effect keys on pathname only.
 */

const positions = new Map<string, number>();
const MAX_ENTRIES = 50;
// Persisted per tab session so back/forward still restores after a full
// page reload / shell remount, not only within one SPA lifetime.
const STORAGE_KEY = 'pos-main-scroll-positions';
let hydrated = false;
let persistTimer = 0;

function hydrate() {
  if (hydrated || typeof window === 'undefined') return;
  hydrated = true;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === 'number' && Number.isFinite(value)) positions.set(key, value);
      }
    }
  } catch {
    // Corrupt/unavailable storage — in-memory map still works.
  }
}

function persist() {
  if (typeof window === 'undefined') return;
  window.clearTimeout(persistTimer);
  // Debounced: scroll events fire continuously.
  persistTimer = window.setTimeout(() => {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(positions)));
    } catch {
      // Storage full/unavailable — in-memory map still works.
    }
  }, 150);
}

function remember(key: string, top: number) {
  hydrate();
  positions.delete(key);
  positions.set(key, top);
  if (positions.size > MAX_ENTRIES) {
    const oldest = positions.keys().next().value;
    if (oldest !== undefined) positions.delete(oldest);
  }
  persist();
}

function recall(key: string): number {
  hydrate();
  return positions.get(key) ?? 0;
}

function currentKey(pathname: string) {
  return pathname + (typeof window === 'undefined' ? '' : window.location.search);
}

export function useMainScrollRestoration(pathname: string | null) {
  const mainRef = useRef<HTMLElement | null>(null);
  const keyRef = useRef<string | null>(null);
  const firstRenderRef = useRef(true);
  const pendingPopRef = useRef(false);
  // While a popstate restore is in flight, scroll events fired by the
  // content swap / clamping must not overwrite the saved position.
  const suppressSaveRef = useRef(false);

  const detachRef = useRef<(() => void) | null>(null);
  const setMainRef = useCallback((el: HTMLElement | null) => {
    detachRef.current?.();
    detachRef.current = null;
    mainRef.current = el;
    if (!el) return;
    // Synchronous save: a Map write is cheap, and deferring to rAF could
    // lose the position if the user navigates in the same frame.
    const onScroll = () => {
      if (suppressSaveRef.current || keyRef.current === null) return;
      remember(keyRef.current, el.scrollTop);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    detachRef.current = () => el.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
    const onPopState = () => {
      pendingPopRef.current = true;
      suppressSaveRef.current = true;
    };
    window.addEventListener('popstate', onPopState);
    const onHide = () => {
      window.clearTimeout(persistTimer);
      try {
        window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(positions)));
      } catch { /* ignore */ }
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('pagehide', onHide);
    };
  }, []);

  useEffect(() => {
    if (!pathname) return;
    const key = currentKey(pathname);
    const el = mainRef.current;

    if (firstRenderRef.current) {
      firstRenderRef.current = false;
      keyRef.current = key;
      pendingPopRef.current = false;
      suppressSaveRef.current = false;
      // Full reload / browser back-forward landing: restore the saved
      // position for this entry. A fresh navigate starts at the top.
      const navType = performance.getEntriesByType?.('navigation')[0] as
        | PerformanceNavigationTiming
        | undefined;
      if (el && (navType?.type === 'reload' || navType?.type === 'back_forward')) {
        const saved = recall(key);
        if (saved > 0) {
          suppressSaveRef.current = true;
          el.scrollTop = saved;
          const timers = [120, 400].map(ms =>
            window.setTimeout(() => {
              if (el.scrollTop < saved - 2) el.scrollTop = saved;
            }, ms),
          );
          const done = window.setTimeout(() => {
            suppressSaveRef.current = false;
          }, 450);
          return () => {
            timers.forEach(clearTimeout);
            clearTimeout(done);
            suppressSaveRef.current = false;
          };
        }
      }
      return;
    }
    if (keyRef.current === key) return;
    keyRef.current = key;
    if (!el) {
      pendingPopRef.current = false;
      suppressSaveRef.current = false;
      return;
    }

    const isPop = pendingPopRef.current;
    pendingPopRef.current = false;

    // Hash navigation: land on the target inside <main> if it exists.
    const hash = window.location.hash;
    if (hash.length > 1) {
      suppressSaveRef.current = false;
      const target = document.getElementById(decodeURIComponent(hash.slice(1)));
      if (target && el.contains(target)) {
        target.scrollIntoView({ block: 'start', behavior: 'auto' });
        return;
      }
    }

    if (!isPop) {
      // Intentional top on new navigation. Direct assignment (not
      // scrollTo) so CSS scroll-behavior can never animate the jump.
      // No save-suppression needed: keyRef already points at the new
      // page, so the resulting scroll event saves the correct key.
      suppressSaveRef.current = false;
      el.scrollTop = 0;
      remember(key, 0);
      return;
    }

    // Back/forward: restore, retrying briefly while async content
    // grows to its saved height. Any user scroll input cancels retries.
    const saved = recall(key);
    suppressSaveRef.current = true;
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      // User took over scrolling: resume saving their position at once.
      suppressSaveRef.current = false;
    };
    el.addEventListener('wheel', cancel, { passive: true, once: true });
    el.addEventListener('touchstart', cancel, { passive: true, once: true });
    const apply = () => {
      if (!cancelled) el.scrollTop = saved;
    };
    apply();
    const timers = [60, 180, 400].map(ms =>
      window.setTimeout(() => {
        if (!cancelled && el.scrollTop < saved - 2) apply();
      }, ms),
    );
    const done = window.setTimeout(() => {
      suppressSaveRef.current = false;
    }, 450);
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
      clearTimeout(done);
      el.removeEventListener('wheel', cancel);
      el.removeEventListener('touchstart', cancel);
      suppressSaveRef.current = false;
    };
  }, [pathname]);

  return setMainRef;
}
