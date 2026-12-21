// @vitest-environment happy-dom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { snapshotScrollPositions, restoreScrollPositions } from '../scrollPreservation';

/**
 * The hook is a page-lifetime singleton (module state + history patch),
 * so each test re-imports a fresh module instance. Navigation is driven
 * through the real History API (pushState/back/forward) the way Next.js
 * App Router drives it, and the pathname prop follows location.
 */

type Hook = typeof import('../useMainScrollRestoration').useMainScrollRestoration;
let useMainScrollRestoration: Hook;

beforeEach(async () => {
  cleanup();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.resetModules();
  ({ useMainScrollRestoration } = await import('../useMainScrollRestoration'));
});

afterEach(cleanup);

function MainHarness({ pathname }: { pathname: string }) {
  const mainRef = useMainScrollRestoration(pathname);
  return (
    <main ref={mainRef} data-testid="main">
      <div style={{ height: 3000 }} />
    </main>
  );
}

/** Bookings/POS shape: fixed header + inner overflow column; main never scrolls. */
function InnerHarness({ pathname, pageKey }: { pathname: string; pageKey: string }) {
  const mainRef = useMainScrollRestoration(pathname);
  return (
    <main ref={mainRef} data-testid="main">
      <div key={pageKey}>
        <div>header</div>
        <div data-testid="scroller" data-scroll-restore="list">
          <div data-testid="content" style={{ height: 3000 }} />
        </div>
      </div>
    </main>
  );
}

function scrollTo(el: HTMLElement, top: number) {
  el.scrollTop = top;
  fireEvent.scroll(el);
}

/** Simulate browser clamping: scrollTop cannot exceed the content height. */
function clampScroller(el: HTMLElement, state: { max: number }) {
  let value = 0;
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => value,
    set: (next: number) => {
      value = Math.max(0, Math.min(next, state.max));
    },
  });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 500 });
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    get: () => state.max + 500,
  });
}

async function goBackTo(pathname: string) {
  window.history.back();
  await waitFor(() => expect(window.location.pathname).toBe(pathname));
}

describe('useMainScrollRestoration (inner <main> scroller)', () => {
  it('scrolls to top on new navigation and restores position on back/forward', async () => {
    window.history.replaceState(null, '', '/scroll-a');
    const { rerender, getByTestId } = render(<MainHarness pathname="/scroll-a" />);
    const main = getByTestId('main');
    scrollTo(main, 300);

    // New navigation: intentional top, not the previous page's offset.
    window.history.pushState({}, '', '/scroll-b');
    rerender(<MainHarness pathname="/scroll-b" />);
    expect(main.scrollTop).toBe(0);
    scrollTo(main, 50);

    // Back: restore /scroll-a's position.
    await goBackTo('/scroll-a');
    rerender(<MainHarness pathname="/scroll-a" />);
    await waitFor(() => expect(main.scrollTop).toBe(300));

    // Forward: restore /scroll-b's position.
    window.history.forward();
    await waitFor(() => expect(window.location.pathname).toBe('/scroll-b'));
    rerender(<MainHarness pathname="/scroll-b" />);
    await waitFor(() => expect(main.scrollTop).toBe(50));
  });

  it('leaves scroll untouched when only the query changes (same pathname)', () => {
    window.history.replaceState(null, '', '/scroll-tabs');
    const { rerender, getByTestId } = render(<MainHarness pathname="/scroll-tabs" />);
    const main = getByTestId('main');
    scrollTo(main, 220);
    rerender(<MainHarness pathname="/scroll-tabs" />);
    expect(main.scrollTop).toBe(220);
  });

  it('persists positions to sessionStorage (flush on pagehide)', () => {
    window.history.replaceState(null, '', '/scroll-persist');
    const { getByTestId } = render(<MainHarness pathname="/scroll-persist" />);
    scrollTo(getByTestId('main'), 275);
    fireEvent(window, new Event('pagehide'));
    const stored = JSON.parse(window.sessionStorage.getItem('pos-main-scroll-positions') ?? '{}');
    expect(stored.v).toBe(2);
    expect(stored.paths['/scroll-persist'].main).toBe(275);
  });

  it('restores to top for a back navigation to a never-scrolled page', async () => {
    window.history.replaceState(null, '', '/scroll-c');
    const { rerender, getByTestId } = render(<MainHarness pathname="/scroll-c" />);
    const main = getByTestId('main');
    window.history.pushState({}, '', '/scroll-d');
    rerender(<MainHarness pathname="/scroll-d" />);
    scrollTo(main, 180);
    await goBackTo('/scroll-c');
    rerender(<MainHarness pathname="/scroll-c" />);
    await waitFor(() => expect(main.scrollTop).toBe(0));
  });

  it('keeps separate positions for two history entries of the same pathname', async () => {
    window.history.replaceState(null, '', '/same-page');
    const { getByTestId } = render(<MainHarness pathname="/same-page" />);
    const main = getByTestId('main');
    scrollTo(main, 111);

    // Query push = new history entry, same pathname: scroll stays,
    // saves now belong to the new entry.
    window.history.pushState({}, '', '/same-page?tab=2');
    expect(main.scrollTop).toBe(111);
    scrollTo(main, 222);

    // Back to the first entry restores its position, forward the second.
    window.history.back();
    await waitFor(() => expect(window.location.search).toBe(''));
    await waitFor(() => expect(main.scrollTop).toBe(111));
    window.history.forward();
    await waitFor(() => expect(window.location.search).toBe('?tab=2'));
    await waitFor(() => expect(main.scrollTop).toBe(222));
  });
});

describe('useMainScrollRestoration (inner page scroller, bookings/POS shape)', () => {
  it('restores the inner column on back even though <main> never scrolls', async () => {
    window.history.replaceState(null, '', '/bookings-like');
    const { rerender, getByTestId } = render(
      <InnerHarness pathname="/bookings-like" pageKey="a" />,
    );
    const scroller = getByTestId('scroller');
    scrollTo(scroller, 640);
    expect(getByTestId('main').scrollTop).toBe(0);

    window.history.pushState({}, '', '/other-page');
    rerender(<InnerHarness pathname="/other-page" pageKey="b" />);

    await goBackTo('/bookings-like');
    // Page remounts: a brand-new scroller element at scrollTop 0.
    rerender(<InnerHarness pathname="/bookings-like" pageKey="a2" />);
    await waitFor(() => expect(getByTestId('scroller').scrollTop).toBe(640));
  });

  it('keeps retrying while async content grows, without clamp overwriting the saved position', async () => {
    window.history.replaceState(null, '', '/growing');
    const { rerender, getByTestId } = render(<InnerHarness pathname="/growing" pageKey="a" />);
    const tall = { max: 2000 };
    clampScroller(getByTestId('scroller'), tall);
    scrollTo(getByTestId('scroller'), 800);

    window.history.pushState({}, '', '/away');
    rerender(<InnerHarness pathname="/away" pageKey="b" />);

    await goBackTo('/growing');
    rerender(<InnerHarness pathname="/growing" pageKey="a2" />);
    // Skeleton phase: content only tall enough for 200px; restore clamps.
    const short = { max: 200 };
    const scroller = getByTestId('scroller');
    clampScroller(scroller, short);
    await waitFor(() => expect(scroller.scrollTop).toBe(200));

    // The clamp must not overwrite the saved 800.
    fireEvent.scroll(scroller);
    fireEvent(window, new Event('pagehide'));
    const stored = JSON.parse(window.sessionStorage.getItem('pos-main-scroll-positions') ?? '{}');
    expect(stored.paths['/growing']['attr:list']).toBe(800);

    // Data arrives, content grows: restore reaches the saved offset.
    short.max = 2000;
    scroller.appendChild(document.createElement('div'));
    await waitFor(() => expect(scroller.scrollTop).toBe(800));
  });

  it('user scroll input cancels restore retries', async () => {
    window.history.replaceState(null, '', '/cancel-restore');
    const { rerender, getByTestId } = render(
      <InnerHarness pathname="/cancel-restore" pageKey="a" />,
    );
    clampScroller(getByTestId('scroller'), { max: 2000 });
    scrollTo(getByTestId('scroller'), 800);

    window.history.pushState({}, '', '/away2');
    rerender(<InnerHarness pathname="/away2" pageKey="b" />);

    await goBackTo('/cancel-restore');
    rerender(<InnerHarness pathname="/cancel-restore" pageKey="a2" />);
    const short = { max: 200 };
    const scroller = getByTestId('scroller');
    clampScroller(scroller, short);
    await waitFor(() => expect(scroller.scrollTop).toBe(200));

    fireEvent.wheel(scroller);
    short.max = 2000;
    scroller.appendChild(document.createElement('div'));
    // Give retries a chance to (incorrectly) fire.
    await new Promise(resolve => setTimeout(resolve, 350));
    expect(scroller.scrollTop).toBe(200);
  });
});

describe('useMainScrollRestoration (phase 3 live failures)', () => {
  it('re-applies restore when an external reset yanks scroll to top after reaching target', async () => {
    window.history.replaceState(null, '', '/guard-a');
    const { rerender, getByTestId } = render(<InnerHarness pathname="/guard-a" pageKey="a" />);
    scrollTo(getByTestId('scroller'), 640);
    window.history.pushState({}, '', '/guard-b');
    rerender(<InnerHarness pathname="/guard-b" pageKey="b" />);
    await goBackTo('/guard-a');
    rerender(<InnerHarness pathname="/guard-a" pageKey="a2" />);
    await waitFor(() => expect(getByTestId('scroller').scrollTop).toBe(640));
    // Next scrollIntoView/focus on segment reveal resets to top.
    getByTestId('scroller').scrollTop = 0;
    await waitFor(() => expect(getByTestId('scroller').scrollTop).toBe(640));
  });

  it('snapshots scroll on push even without a scroll event', async () => {
    window.history.replaceState(null, '', '/snap-a');
    const { rerender, getByTestId } = render(<InnerHarness pathname="/snap-a" pageKey="a" />);
    // Programmatic/inertia position: no scroll event fired.
    getByTestId('scroller').scrollTop = 512;
    window.history.pushState({}, '', '/snap-b');
    rerender(<InnerHarness pathname="/snap-b" pageKey="b" />);
    await goBackTo('/snap-a');
    rerender(<InnerHarness pathname="/snap-a" pageKey="a2" />);
    await waitFor(() => expect(getByTestId('scroller').scrollTop).toBe(512));
  });

  it('a tap (pointerdown) does not cancel restore retries', async () => {
    window.history.replaceState(null, '', '/tap-a');
    const { rerender, getByTestId } = render(<InnerHarness pathname="/tap-a" pageKey="a" />);
    clampScroller(getByTestId('scroller'), { max: 2000 });
    scrollTo(getByTestId('scroller'), 800);
    window.history.pushState({}, '', '/tap-b');
    rerender(<InnerHarness pathname="/tap-b" pageKey="b" />);
    await goBackTo('/tap-a');
    rerender(<InnerHarness pathname="/tap-a" pageKey="a2" />);
    const short = { max: 200 };
    const scroller = getByTestId('scroller');
    clampScroller(scroller, short);
    await waitFor(() => expect(scroller.scrollTop).toBe(200));
    fireEvent.pointerDown(scroller);
    fireEvent.touchStart(scroller);
    short.max = 2000;
    scroller.appendChild(document.createElement('div'));
    await waitFor(() => expect(scroller.scrollTop).toBe(800));
  });
});

describe('scrollPreservation (drawer lock guard)', () => {
  it('restores scrolled containers reset while an overlay was open', () => {
    window.history.replaceState(null, '', '/scroll-overlay');
    const { getByTestId } = render(<MainHarness pathname="/scroll-overlay" />);
    const main = getByTestId('main');
    main.scrollTop = 420;
    const snapshot = snapshotScrollPositions();
    main.scrollTop = 0; // simulated body-lock reset
    restoreScrollPositions(snapshot);
    expect(main.scrollTop).toBe(420);
  });
});
