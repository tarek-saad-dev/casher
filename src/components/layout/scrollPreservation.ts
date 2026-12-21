'use client';

/**
 * Snapshot/restore scroll positions of every currently-scrolled element.
 *
 * Overlay drawers that lock body scroll (overflow:hidden on <body>) can
 * reset inner scroll containers in some browsers — the app shell's
 * <main>, POS columns, etc. jump back to the top when the drawer opens
 * or closes, even though the user never scrolled the background.
 * Capturing positions before the lock and restoring them after
 * open/close makes the background scroll survive the overlay.
 */
export type ScrollSnapshot = { el: HTMLElement; top: number; left: number }[];

export function snapshotScrollPositions(root: ParentNode = document): ScrollSnapshot {
  const snapshot: ScrollSnapshot = [];
  root.querySelectorAll<HTMLElement>('*').forEach(el => {
    if (el.scrollTop > 0 || el.scrollLeft !== 0) {
      snapshot.push({ el, top: el.scrollTop, left: el.scrollLeft });
    }
  });
  return snapshot;
}

export function restoreScrollPositions(snapshot: ScrollSnapshot) {
  for (const { el, top, left } of snapshot) {
    if (!el.isConnected) continue;
    if (el.scrollTop !== top) el.scrollTop = top;
    if (el.scrollLeft !== left) el.scrollLeft = left;
  }
}
