// @vitest-environment happy-dom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useMainScrollRestoration } from '../useMainScrollRestoration';
import { snapshotScrollPositions, restoreScrollPositions } from '../scrollPreservation';

afterEach(cleanup);

function Harness({ pathname }: { pathname: string }) {
  const mainRef = useMainScrollRestoration(pathname);
  return (
    <main ref={mainRef} data-testid="main">
      <div style={{ height: 3000 }} />
    </main>
  );
}

function scrollMainTo(main: HTMLElement, top: number) {
  main.scrollTop = top;
  fireEvent.scroll(main);
}

describe('useMainScrollRestoration (inner <main> scroller)', () => {
  it('scrolls to top on new navigation and restores position on back/forward', () => {
    const { rerender, getByTestId } = render(<Harness pathname="/scroll-a" />);
    const main = getByTestId('main');
    scrollMainTo(main, 300);

    // New navigation: intentional top, not the previous page's offset.
    rerender(<Harness pathname="/scroll-b" />);
    expect(main.scrollTop).toBe(0);
    scrollMainTo(main, 50);

    // Back: restore /scroll-a's position.
    fireEvent(window, new PopStateEvent('popstate'));
    rerender(<Harness pathname="/scroll-a" />);
    expect(main.scrollTop).toBe(300);

    // Forward: restore /scroll-b's position.
    fireEvent(window, new PopStateEvent('popstate'));
    rerender(<Harness pathname="/scroll-b" />);
    expect(main.scrollTop).toBe(50);
  });

  it('leaves scroll untouched when only the query changes (same pathname)', () => {
    const { rerender, getByTestId } = render(<Harness pathname="/scroll-tabs" />);
    const main = getByTestId('main');
    scrollMainTo(main, 220);
    rerender(<Harness pathname="/scroll-tabs" />);
    expect(main.scrollTop).toBe(220);
  });

  it('persists positions to sessionStorage (flush on pagehide)', () => {
    window.sessionStorage.clear();
    const { getByTestId } = render(<Harness pathname="/scroll-persist" />);
    scrollMainTo(getByTestId('main'), 275);
    fireEvent(window, new Event('pagehide'));
    const stored = JSON.parse(window.sessionStorage.getItem('pos-main-scroll-positions') ?? '{}');
    expect(stored['/scroll-persist']).toBe(275);
  });

  it('restores to top for a back navigation to a never-scrolled page', () => {
    const { rerender, getByTestId } = render(<Harness pathname="/scroll-c" />);
    const main = getByTestId('main');
    rerender(<Harness pathname="/scroll-d" />);
    scrollMainTo(main, 180);
    fireEvent(window, new PopStateEvent('popstate'));
    rerender(<Harness pathname="/scroll-c" />);
    expect(main.scrollTop).toBe(0);
  });
});

describe('scrollPreservation (drawer lock guard)', () => {
  it('restores scrolled containers reset while an overlay was open', () => {
    const { getByTestId } = render(<Harness pathname="/scroll-overlay" />);
    const main = getByTestId('main');
    main.scrollTop = 420;
    const snapshot = snapshotScrollPositions();
    main.scrollTop = 0; // simulated body-lock reset
    restoreScrollPositions(snapshot);
    expect(main.scrollTop).toBe(420);
  });
});
