'use client';

import { useCallback, useState } from 'react';

/**
 * UI state (selected tab/category/search) that survives back/forward.
 *
 * Pages remount on traverse, so plain useState resets — e.g. POS
 * category fell back to «الأكثر طلباً» on Back, shrinking the list so
 * the saved scroll offset no longer existed and restoration clamped
 * to the top. Persist per history entry (same `__drvoScrollKey`
 * stamp useMainScrollRestoration writes into history.state) with a
 * pathname fallback for entries predating stamping, in sessionStorage.
 */

const STORAGE_KEY = 'drvo-history-entry-ui-state';
const HISTORY_KEY = '__drvoScrollKey';
const MAX_ENTRIES = 50;

type Store = Record<string, Record<string, unknown>>;

function entryId(): string {
  try {
    const state = window.history.state as Record<string, unknown> | null;
    const key = state?.[HISTORY_KEY];
    if (typeof key === 'string' && key) return `e:${key}`;
  } catch {
    // fall through to pathname identity
  }
  return `p:${window.location.pathname}${window.location.search}`;
}

function readStore(): Store {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

function writeValue(scope: string, name: string, value: unknown) {
  try {
    const store = readStore();
    // Re-insert to refresh LRU order.
    const entry = { ...(store[scope] ?? {}), [name]: value };
    delete store[scope];
    store[scope] = entry;
    const keys = Object.keys(store);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) {
      delete store[key];
    }
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Storage unavailable — state still works for this mount.
  }
}

export function useHistoryEntryState<T>(
  name: string,
  initial: T,
  validate?: (value: unknown) => value is T,
): [T, (value: T | ((prev: T) => T)) => void] {
  const [scope] = useState(() =>
    typeof window === 'undefined' ? 'ssr' : entryId(),
  );
  const [value, setValue] = useState<T>(() => {
    if (typeof window === 'undefined') return initial;
    const store = readStore();
    // Entry scope first, pathname scope as fallback (initial entry may
    // have been saved before its history key was stamped).
    const candidates = [
      store[scope]?.[name],
      store[`p:${window.location.pathname}${window.location.search}`]?.[name],
    ];
    for (const candidate of candidates) {
      if (candidate === undefined) continue;
      if (!validate || validate(candidate)) return candidate as T;
    }
    return initial;
  });

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue(prev => {
        const resolved =
          typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        if (typeof window !== 'undefined') {
          // Save under the *current* entry too: identity may have been
          // stamped after mount.
          writeValue(entryId(), name, resolved);
          writeValue(
            `p:${window.location.pathname}${window.location.search}`,
            name,
            resolved,
          );
        }
        return resolved;
      });
    },
    [name],
  );

  return [value, set];
}
