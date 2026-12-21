'use client';

import { useCallback, useEffect } from 'react';

/**
 * Scroll management for the app shell.
 *
 * The page itself never scrolls (100dvh shell, overflow hidden), and —
 * crucially — most pages do not scroll the shell `<main>` either:
 * /bookings, mobile POS, operations, queue etc. each own an inner
 * `overflow-y-auto` column under a fixed header, so `<main>` sits at
 * scrollTop 0 forever. Phase 1 only tracked `<main>`, which is why
 * back/forward on POS/bookings always landed at the top (live PR #639).
 *
 * This version tracks the *actual* scrollers:
 *
 * - A capture-phase document scroll listener records every scrolled
 *   element inside `<main>` (main itself + inner columns), keyed by
 *   history entry (a key stamped into `history.state` via wrapped
 *   pushState/replaceState, so the same pathname visited twice keeps
 *   two positions) with a pathname+search fallback for entries that
 *   predate stamping (initial load, reload, shell remount). Positions
 *   persist in sessionStorage for reload/back-forward landings.
 * - Elements are re-found after remount by structural signature
 *   (tag + sibling index path from `<main>`, or `data-scroll-restore`
 *   when a page provides one), with a largest-scroller fallback.
 * - Back/forward (popstate) restores instantly (`scroll-behavior`
 *   forced to auto during the session) and keeps retrying via
 *   MutationObserver/ResizeObserver/interval until async content has
 *   grown tall enough to reach the saved offset (4s cap) — the old
 *   fixed 450ms retry window expired before data arrived. Any user
 *   scroll input (wheel/touch/pointer/scroll keys) cancels retries.
 * - Saves are suppressed during a restore, and clamp events (content
 *   shrinking to a skeleton, browser clamping scrollTop) never
 *   overwrite a larger saved position unless the user actually
 *   scrolled recently.
 * - New navigation (push/replace to a different pathname): `<main>`
 *   goes to top; inner scrollers are fresh DOM on page remount.
 *   Same-pathname query changes are untouched.
 *
 * Next.js notes (16.2): App Router patches pushState/replaceState
 * itself and drops custom history state on push
 * (`preserveCustomHistoryState: false`), but internal navigations call
 * `window.history.pushState`, so wrapping it stamps our key into the
 * entry regardless of patch order. Traverse (back/forward) preserves
 * custom state and does not scroll (focusAndScrollRef is carried
 * over, already consumed), so restoration here does not fight Next.
 * The initial entry is only stamped when it already carries Next's
 * `__NA` marker — stamping a bare `{key}` state would make Next's
 * popstate handler treat the entry as foreign and reload the page.
 */

const STORAGE_KEY = 'pos-main-scroll-positions';
const HISTORY_KEY = '__drvoScrollKey';
const MAX_ENTRIES = 50;
const MAX_SIGS_PER_ENTRY = 12;
const RESTORE_TIMEOUT_MS = 6000;
// After reaching the saved offset, keep guarding: Next's
// InnerScrollAndFocusHandler runs scrollIntoView()+focus() when the
// async segment reveals, which can yank the inner scroller back to
// the top *after* a restore that finished early (live PR #640:
// back/forward still landed at top on POS/bookings). Re-apply on
// drift during this window unless the user actually scrolls.
const RESTORE_GUARD_MS = 2500;
const USER_INPUT_WINDOW_MS = 1000;

type Pos = { top: number; left: number };
type EntryPositions = Map<string, Pos>;

const byEntry = new Map<string, EntryPositions>();
const byPath = new Map<string, EntryPositions>();

let hydrated = false;
let persistTimer = 0;
let bootstrapped = false;
let mainEl: HTMLElement | null = null;
let mainSeenOnce = false;
let currentEntryKey: string | null = null;
let currentPathKey: string | null = null;
let renderedPathname: string | null = null;
let handledPathKey: string | null = null;
let handledEntryKey: string | null = null;
let suppressSaves = false;
let lastUserInputAt = 0;
let pendingPop: { entryKey: string | null; pathKey: string } | null = null;
let restoreSession: { cancel: () => void } | null = null;
let keyCounter = 0;

function genEntryKey(): string {
  keyCounter += 1;
  return `e${Date.now().toString(36)}-${keyCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function pathKeyOf(pathname: string, search: string): string {
  return pathname + search;
}

function locationPathKey(): string {
  return pathKeyOf(window.location.pathname, window.location.search);
}

/* ------------------------------------------------------------------ */
/* Persistence (sessionStorage, v2; v1 was { [path]: mainScrollTop })  */
/* ------------------------------------------------------------------ */

function hydrate() {
  if (hydrated || typeof window === 'undefined') return;
  hydrated = true;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    const obj = parsed as Record<string, unknown>;
    const loadInto = (target: Map<string, EntryPositions>, source: unknown) => {
      if (!source || typeof source !== 'object') return;
      for (const [key, sigs] of Object.entries(source as Record<string, unknown>)) {
        if (!sigs || typeof sigs !== 'object') continue;
        const entry: EntryPositions = new Map();
        for (const [sig, top] of Object.entries(sigs as Record<string, unknown>)) {
          if (typeof top === 'number' && Number.isFinite(top)) {
            entry.set(sig, { top, left: 0 });
          }
        }
        if (entry.size > 0) target.set(key, entry);
      }
    };
    if (obj.v === 2) {
      loadInto(byEntry, obj.entries);
      loadInto(byPath, obj.paths);
    } else {
      // v1 migration: { [pathname+search]: mainScrollTop }
      for (const [key, value] of Object.entries(obj)) {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          byPath.set(key, new Map([['main', { top: value, left: 0 }]]));
        }
      }
    }
  } catch {
    // Corrupt/unavailable storage — in-memory maps still work.
  }
}

function serialize(): string {
  const dump = (source: Map<string, EntryPositions>) => {
    const out: Record<string, Record<string, number>> = {};
    for (const [key, sigs] of source) {
      const tops: Record<string, number> = {};
      for (const [sig, pos] of sigs) {
        if (pos.top > 0) tops[sig] = Math.round(pos.top);
      }
      if (Object.keys(tops).length > 0) out[key] = tops;
    }
    return out;
  };
  return JSON.stringify({ v: 2, entries: dump(byEntry), paths: dump(byPath) });
}

function flushPersist() {
  if (typeof window === 'undefined') return;
  window.clearTimeout(persistTimer);
  try {
    window.sessionStorage.setItem(STORAGE_KEY, serialize());
  } catch {
    // Storage full/unavailable — in-memory maps still work.
  }
}

function persist() {
  if (typeof window === 'undefined') return;
  window.clearTimeout(persistTimer);
  // Debounced: scroll events fire continuously.
  persistTimer = window.setTimeout(flushPersist, 150);
}

function touchLru(map: Map<string, EntryPositions>, key: string): EntryPositions {
  const existing = map.get(key);
  if (existing) {
    map.delete(key);
    map.set(key, existing);
    return existing;
  }
  const created: EntryPositions = new Map();
  map.set(key, created);
  if (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined && oldest !== key) map.delete(oldest);
  }
  return created;
}

function setPos(entry: EntryPositions, sig: string, pos: Pos) {
  entry.delete(sig);
  entry.set(sig, pos);
  if (entry.size > MAX_SIGS_PER_ENTRY) {
    // Evict the smallest non-main offset; main + page columns matter most.
    let victim: string | null = null;
    let victimTop = Infinity;
    for (const [s, p] of entry) {
      if (s !== 'main' && s !== sig && p.top < victimTop) {
        victim = s;
        victimTop = p.top;
      }
    }
    if (victim) entry.delete(victim);
  }
}

function savedPositions(entryKey: string | null, pathKey: string): EntryPositions {
  hydrate();
  const merged: EntryPositions = new Map();
  const fromPath = byPath.get(pathKey);
  if (fromPath) for (const [sig, pos] of fromPath) merged.set(sig, pos);
  const fromEntry = entryKey ? byEntry.get(entryKey) : undefined;
  if (fromEntry) for (const [sig, pos] of fromEntry) merged.set(sig, pos);
  return merged;
}

/* ------------------------------------------------------------------ */
/* Element signatures                                                  */
/* ------------------------------------------------------------------ */

function signatureOf(el: Element): string | null {
  if (!mainEl) return null;
  if (el === mainEl) return 'main';
  const attr = el.getAttribute('data-scroll-restore');
  if (attr) return `attr:${attr}`;
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node !== mainEl) {
    const parent: Element | null = node.parentElement;
    if (!parent) return null;
    const index = Array.prototype.indexOf.call(parent.children, node);
    parts.unshift(`${node.tagName}:${index}`);
    node = parent;
  }
  return node === mainEl ? parts.join('/') : null;
}

function findBySignature(sig: string): HTMLElement | null {
  if (!mainEl) return null;
  if (sig === 'main') return mainEl;
  if (sig.startsWith('attr:')) {
    const value = sig.slice(5).replace(/["\\]/g, '\\$&');
    return mainEl.querySelector<HTMLElement>(`[data-scroll-restore="${value}"]`);
  }
  let node: Element = mainEl;
  for (const part of sig.split('/')) {
    const [tag, indexRaw] = part.split(':');
    const child = node.children[Number(indexRaw)];
    if (!child || child.tagName !== tag) return null;
    node = child;
  }
  return node as HTMLElement;
}

function isInOverlay(el: Element): boolean {
  return Boolean(el.closest('[role="dialog"], [aria-modal="true"]'));
}

/** Largest vertical scroller inside main — fallback when signatures drift. */
function fallbackScroller(): HTMLElement | null {
  if (!mainEl) return null;
  let best: HTMLElement | null = null;
  let bestOverflow = 8;
  mainEl.querySelectorAll<HTMLElement>('*').forEach(el => {
    if (isInOverlay(el)) return;
    const overflow = el.scrollHeight - el.clientHeight;
    if (overflow > bestOverflow) {
      bestOverflow = overflow;
      best = el;
    }
  });
  return best;
}

/* ------------------------------------------------------------------ */
/* Saving                                                              */
/* ------------------------------------------------------------------ */

function onScrollCapture(event: Event) {
  if (suppressSaves || !mainEl) return;
  const el = event.target;
  if (!(el instanceof Element)) return;
  if (el !== mainEl && !mainEl.contains(el)) return;
  if (isInOverlay(el)) return;
  const sig = signatureOf(el);
  if (!sig) return;
  const top = el.scrollTop;
  const left = el.scrollLeft;
  if (!currentPathKey) return;

  const entry = currentEntryKey ? touchLru(byEntry, currentEntryKey) : null;
  const path = touchLru(byPath, currentPathKey);
  const prev = entry?.get(sig) ?? path.get(sig);

  // First-seen zero is a clamp/remount artefact, not a user position.
  if (!prev && top <= 0 && left === 0) return;
  // Clamp guard: content shrank below the saved offset (skeleton swap,
  // data not yet loaded) and the browser clamped scrollTop down. That
  // must not overwrite the saved position — unless the user just
  // scrolled there themselves.
  if (
    prev &&
    top < prev.top - 2 &&
    Date.now() - lastUserInputAt > USER_INPUT_WINDOW_MS
  ) {
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll < prev.top - 2 && top <= maxScroll + 2) return;
  }

  const pos = { top, left };
  if (entry) setPos(entry, sig, pos);
  setPos(path, sig, pos);
  persist();
}

/**
 * Snapshot every scrolled element under <main> into the current
 * entry/path. Called right before push/pop switches identity, so a
 * position is saved even if its scroll events were missed (inertia
 * after last event, programmatic scroll, capture listener installed
 * after the scroll happened).
 */
function snapshotCurrentScrollers() {
  if (!mainEl || !currentPathKey || suppressSaves) return;
  const entry = currentEntryKey ? touchLru(byEntry, currentEntryKey) : null;
  const path = touchLru(byPath, currentPathKey);
  const visit = (el: Element) => {
    if (isInOverlay(el)) return;
    const top = el.scrollTop;
    const left = el.scrollLeft;
    if (top <= 0 && left === 0) return;
    const sig = signatureOf(el);
    if (!sig) return;
    const pos = { top, left };
    if (entry) setPos(entry, sig, pos);
    setPos(path, sig, pos);
  };
  visit(mainEl);
  mainEl.querySelectorAll('*').forEach(visit);
  flushPersist();
}

/* ------------------------------------------------------------------ */
/* Restoring                                                           */
/* ------------------------------------------------------------------ */

function cancelRestore() {
  restoreSession?.cancel();
  restoreSession = null;
}

function startRestore(entryKey: string | null, pathKey: string, pathname: string) {
  cancelRestore();
  const saved = savedPositions(entryKey, pathKey);
  let targets = [...saved.entries()].filter(([, pos]) => pos.top > 0 || pos.left !== 0);
  if (!mainEl) {
    suppressSaves = false;
    return;
  }
  if (targets.length === 0) {
    // Never-scrolled page: inner scrollers remount at 0, but <main>
    // persists across pages carrying the previous page's offset.
    targets = [['main', { top: 0, left: 0 }]];
  }

  suppressSaves = true;
  const startedAt = Date.now();
  let reachedAt = 0;
  let done = false;
  const touched = new Map<HTMLElement, string>();
  let mutationObserver: MutationObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let interval = 0;
  let raf = 0;

  const finish = () => {
    if (done) return;
    done = true;
    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
    window.clearInterval(interval);
    cancelAnimationFrame(raf);
    for (const [el, original] of touched) el.style.scrollBehavior = original;
    suppressSaves = false;
    if (restoreSession?.cancel === cancel) restoreSession = null;
  };
  const cancel = () => finish();

  const apply = () => {
    if (done || !mainEl) return;
    // Wait until React has rendered the target page; applying to the
    // outgoing page's identically-signed scroller would yank it.
    if (renderedPathname !== pathname) {
      if (Date.now() - startedAt > RESTORE_TIMEOUT_MS) finish();
      return;
    }
    // Resolve signatures first; fall back to the largest scroller only
    // when no inner signature matched at all (structure drifted).
    const resolved = new Map<string, HTMLElement>();
    let innerMatched = false;
    for (const [sig] of targets) {
      const el = findBySignature(sig);
      if (el) {
        resolved.set(sig, el);
        if (sig !== 'main') innerMatched = true;
      }
    }
    if (!innerMatched) {
      const innerTargets = targets.filter(([sig]) => sig !== 'main');
      if (innerTargets.length > 0) {
        const fallback = fallbackScroller();
        if (fallback) {
          const biggest = innerTargets.reduce((a, b) => (b[1].top > a[1].top ? b : a));
          resolved.set(biggest[0], fallback);
        }
      }
    }

    let allReached = resolved.size > 0;
    for (const [sig, pos] of targets) {
      const el = resolved.get(sig);
      if (!el) {
        allReached = false;
        continue;
      }
      if (!touched.has(el)) {
        touched.set(el, el.style.scrollBehavior);
        // Instant jump: CSS scroll-behavior:smooth must not animate it.
        el.style.scrollBehavior = 'auto';
        resizeObserver?.observe(el);
      }
      if (Math.abs(el.scrollTop - pos.top) > 2) el.scrollTop = pos.top;
      if (Math.abs(el.scrollLeft - pos.left) > 2) el.scrollLeft = pos.left;
      if (Math.abs(el.scrollTop - pos.top) > 2) allReached = false;
    }
    const now = Date.now();
    if (allReached) {
      if (!reachedAt) reachedAt = now;
      // Guard window: an external reset (Next scrollIntoView/focus on
      // segment reveal, skeleton swap) re-triggers apply via the
      // observers/interval and gets corrected until stable.
      if (now - reachedAt > RESTORE_GUARD_MS) finish();
    } else {
      reachedAt = 0;
    }
    if (now - startedAt > RESTORE_TIMEOUT_MS) finish();
  };

  const schedule = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(apply);
  };

  if (typeof MutationObserver !== 'undefined') {
    mutationObserver = new MutationObserver(schedule);
    mutationObserver.observe(mainEl, { childList: true, subtree: true });
  }
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(mainEl);
  }
  // Interval backstop: content can grow without DOM mutation under main
  // (images/fonts) and observers may be unavailable.
  interval = window.setInterval(apply, 100);
  restoreSession = { cancel };
  apply();
}

/* ------------------------------------------------------------------ */
/* History stamping + global listeners (installed once)                */
/* ------------------------------------------------------------------ */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function updatePathKeyFromUrl(url: string | URL | null | undefined) {
  if (url == null) return;
  try {
    const parsed = new URL(String(url), window.location.href);
    currentPathKey = pathKeyOf(parsed.pathname, parsed.search);
  } catch {
    // Unparseable URL — pathname effect will resync.
  }
}

const PATCHED = Symbol.for('drvo-scroll-history-patched');
const HANDLER = Symbol.for('drvo-scroll-history-handler');

type HistoryHandler = {
  onPush: (data: unknown, url?: string | URL | null) => unknown;
  onReplace: (data: unknown, url?: string | URL | null) => unknown;
};

function installHistoryPatch() {
  // The wrapper is installed once per page; it delegates to the latest
  // handler so HMR / shell remounts never stack wrappers.
  const slot = window as unknown as Record<symbol, HistoryHandler | undefined>;
  slot[HANDLER] = {
    onPush(data, url) {
      snapshotCurrentScrollers();
      // Every push is a new entry with its own scroll identity. Next
      // drops custom state on push, so stamp here, inside the call.
      currentEntryKey = genEntryKey();
      pendingPop = null;
      cancelRestore();
      suppressSaves = false;
      updatePathKeyFromUrl(url);
      return isPlainObject(data) ? { ...data, [HISTORY_KEY]: currentEntryKey } : data;
    },
    onReplace(data, url) {
      // Replace keeps the entry identity; re-stamp because Next passes
      // a fresh state object (without our key) on tree updates/traverse.
      if (!currentEntryKey) currentEntryKey = genEntryKey();
      updatePathKeyFromUrl(url);
      return isPlainObject(data) ? { ...data, [HISTORY_KEY]: currentEntryKey } : data;
    },
  };

  const history = window.history as History & Record<symbol, boolean>;
  if (history[PATCHED]) return;
  history[PATCHED] = true;
  const originalPush = history.pushState.bind(history);
  const originalReplace = history.replaceState.bind(history);

  history.pushState = function pushState(data: unknown, unused: string, url?: string | URL | null) {
    const stamped = slot[HANDLER] ? slot[HANDLER].onPush(data, url) : data;
    return originalPush(stamped, unused, url);
  };
  history.replaceState = function replaceState(data: unknown, unused: string, url?: string | URL | null) {
    const stamped = slot[HANDLER] ? slot[HANDLER].onReplace(data, url) : data;
    return originalReplace(stamped, unused, url);
  };
}

const SCROLL_KEYS = new Set(['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp', ' ']);

function onUserInput(event: Event) {
  // Only genuine scroll gestures cancel a restore. A tap
  // (pointerdown/touchstart) must not: it killed retries before async
  // content grew, leaving back/forward at the top.
  if (event.type === 'pointermove' && !(event as PointerEvent).buttons) return;
  if (event.type === 'keydown') {
    const keyEvent = event as KeyboardEvent;
    if (!SCROLL_KEYS.has(keyEvent.key)) return;
    const target = keyEvent.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
  }
  lastUserInputAt = Date.now();
  // User took over scrolling: stop fighting them with restore retries.
  cancelRestore();
}

function onPopState(event: PopStateEvent) {
  // Outgoing page is still mounted: capture its exact offsets first.
  snapshotCurrentScrollers();
  const state = event.state as Record<string, unknown> | null;
  const key = state && typeof state[HISTORY_KEY] === 'string' ? (state[HISTORY_KEY] as string) : null;
  currentEntryKey = key ?? genEntryKey();
  currentPathKey = locationPathKey();
  pendingPop = { entryKey: key, pathKey: currentPathKey };
  // Suppress saves immediately: the content swap clamps scrollers
  // before the pathname effect runs. Restore retries gate on
  // renderedPathname, so starting now is safe for query-only pops
  // (pathname effect never fires) and page pops alike.
  suppressSaves = true;
  startRestore(key, currentPathKey, window.location.pathname);
}

function bootstrap() {
  if (bootstrapped || typeof window === 'undefined') return;
  bootstrapped = true;
  hydrate();
  if ('scrollRestoration' in window.history) {
    window.history.scrollRestoration = 'manual';
  }
  installHistoryPatch();
  const state = window.history.state as Record<string, unknown> | null;
  if (state && typeof state[HISTORY_KEY] === 'string') {
    currentEntryKey = state[HISTORY_KEY] as string;
  } else {
    currentEntryKey = genEntryKey();
    // Only stamp an entry Next already owns (__NA); a bare {key} state
    // would make Next reload on pop to this entry. If state is still
    // null, Next's own replaceState passes through our patch and gets
    // stamped with currentEntryKey.
    if (state && state.__NA) {
      try {
        window.history.replaceState({ ...state, [HISTORY_KEY]: currentEntryKey }, '');
      } catch {
        // Non-fatal: pathname fallback still restores.
      }
    }
  }
  currentPathKey = locationPathKey();
  // (installHistoryPatch ran above, before the initial-entry stamp.)
  // Capture phase: scroll does not bubble, but capture reaches every
  // inner scroller — this is what tracks bookings/POS columns.
  document.addEventListener('scroll', onScrollCapture, { capture: true, passive: true });
  window.addEventListener('popstate', onPopState);
  window.addEventListener('pagehide', flushPersist);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPersist();
  });
  for (const type of ['wheel', 'touchmove', 'pointermove', 'keydown'] as const) {
    document.addEventListener(type, onUserInput, { capture: true, passive: true });
  }
}

/* ------------------------------------------------------------------ */
/* Hook                                                                */
/* ------------------------------------------------------------------ */

export function useMainScrollRestoration(pathname: string | null) {
  const setMainRef = useCallback((el: HTMLElement | null) => {
    const previous = mainEl;
    mainEl = el;
    if (!el) return;
    if (!mainSeenOnce) {
      mainSeenOnce = true;
      return;
    }
    // Shell switch (manager/partner/normal) replaced <main> on the same
    // page: re-apply the current entry's positions to the new scroller.
    if (previous !== el && bootstrapped && currentPathKey && renderedPathname) {
      startRestore(currentEntryKey, currentPathKey, renderedPathname);
    }
  }, []);

  useEffect(() => {
    if (!pathname) return;
    bootstrap();
    const pathKey = pathKeyOf(pathname, window.location.search);
    const isFirstPath = handledPathKey === null;
    renderedPathname = pathname;

    // Double-mounted shells (AuthenticatedAppShell + PartnerOnlyShell)
    // run this effect twice for the same navigation; handle it once.
    if (!isFirstPath && handledPathKey === pathKey && handledEntryKey === currentEntryKey) {
      return;
    }
    handledPathKey = pathKey;
    handledEntryKey = currentEntryKey;

    if (isFirstPath) {
      currentPathKey = pathKey;
      // Full reload / browser back-forward landing: restore. A fresh
      // navigate starts at the top (fresh DOM already is).
      const navType = performance.getEntriesByType?.('navigation')[0] as
        | PerformanceNavigationTiming
        | undefined;
      if (navType?.type === 'reload' || navType?.type === 'back_forward') {
        startRestore(currentEntryKey, pathKey, pathname);
      }
      return;
    }

    if (pendingPop && pendingPop.pathKey === pathKey) {
      // Back/forward: popstate already started the restore; make sure
      // it is running now that the target page has rendered.
      const { entryKey } = pendingPop;
      pendingPop = null;
      currentPathKey = pathKey;
      if (!restoreSession) startRestore(entryKey, pathKey, pathname);
      return;
    }

    // New navigation (push/replace to a different pathname).
    pendingPop = null;
    cancelRestore();
    suppressSaves = false;
    currentPathKey = pathKey;

    const hash = window.location.hash;
    if (hash.length > 1 && mainEl) {
      const target = document.getElementById(decodeURIComponent(hash.slice(1)));
      if (target && mainEl.contains(target)) {
        target.scrollIntoView({ block: 'start', behavior: 'auto' });
        return;
      }
    }

    // Intentional top. Inner scrollers remount with the page at 0;
    // <main> persists across pages, so reset it explicitly. Clear the
    // new entry's saved positions (clamp pollution from the swap).
    // Keep the pathname fallback: if an entry key is ever lost, the
    // last position for that path is still the best restore target —
    // clearing it made back/forward land at top whenever stamping
    // missed an entry.
    if (currentEntryKey) byEntry.set(currentEntryKey, new Map());
    if (mainEl && mainEl.scrollTop !== 0) mainEl.scrollTop = 0;
    if (mainEl && mainEl.scrollLeft !== 0) mainEl.scrollLeft = 0;
    persist();
  }, [pathname]);

  return setMainRef;
}
