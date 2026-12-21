// @vitest-environment happy-dom
import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MainNav from '../MainNav';
import { MobileNavProvider } from '../MobileNavContext';

vi.mock('next/navigation', () => ({
  usePathname: () => '/operations',
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: React.ComponentProps<'a'>) => (
    <a href={href} {...props}>{children}</a>
  ),
}));
vi.mock('@/components/providers/PermissionsProvider', () => ({
  usePermissions: () => ({
    canSeePage: () => true,
    access: {},
    loading: false,
    isAuthenticated: true,
  }),
}));
vi.mock('@/components/tenant/TenantShellProvider', () => ({
  useTenantShell: () => ({
    snapshot: { brand: { displayName: 'CUT SALON', logoUrl: null }, isPlatformOperator: false },
    isAppRouteAvailable: () => true,
  }),
}));
vi.mock('@/components/layout/WhatsAppAttentionProvider', () => ({
  useWhatsAppAttention: () => ({ count: 0 }),
}));
vi.mock('@/components/theme/SidebarThemeSwitch', () => ({ default: () => <span>Theme</span> }));
// Desktop top nav is covered by TopNav.test.tsx; isolate the mobile drawer.
vi.mock('../TopNav', () => ({ default: () => null }));

function setup() {
  return render(
    <MobileNavProvider>
      <MainNav />
    </MobileNavProvider>,
  );
}

async function openDrawer() {
  const opener = screen.getByRole('button', { name: 'فتح القائمة' });
  fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'قائمة التنقل' });
  await waitFor(() => expect(dialog.getAttribute('aria-hidden')).toBe('false'));
  return { opener, dialog };
}

beforeEach(() => {
  window.sessionStorage.clear();
  document.documentElement.dir = 'rtl';
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ count: 0 }) })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('mobile drawer scroll stability (regression: tap reset scroll to top)', () => {
  it('keeps the same scroll container node and scrollTop when expanding categories/sections', async () => {
    const { container } = setup();
    const { dialog } = await openDrawer();
    const scroller = container.querySelector('.scrollbar-luxury-v') as HTMLElement;
    expect(scroller).toBeTruthy();
    scroller.scrollTop = 140;

    // Expand every collapsed category, then every collapsed section —
    // each tap re-renders MainNav and used to remount the drawer subtree.
    for (let round = 0; round < 3; round++) {
      const collapsed = within(dialog)
        .getAllByRole('button')
        .filter(b => b.getAttribute('aria-expanded') === 'false');
      if (!collapsed.length) break;
      for (const button of collapsed) fireEvent.click(button);
    }

    expect(container.querySelector('.scrollbar-luxury-v')).toBe(scroller);
    expect(scroller.scrollTop).toBe(140);
    // Expanded state persisted for the session.
    expect(window.sessionStorage.getItem('pos-nav-expanded-categories')).toContain('المراجعة');
    expect(window.sessionStorage.getItem('pos-nav-expanded-sections')).toBeTruthy();
  });

  it('closes on Escape, returns focus to the opener, and unmounts after the transition', async () => {
    setup();
    const { opener, dialog } = await openDrawer();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(dialog.getAttribute('aria-hidden')).toBe('true'));
    expect(document.activeElement).toBe(opener);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'قائمة التنقل' })).toBeNull(), {
      timeout: 2000,
    });
    expect(document.body.style.overflow).toBe('');
  });

  it('closes on backdrop click and on swipe toward the anchored edge', async () => {
    setup();
    const { dialog } = await openDrawer();
    fireEvent.click(dialog);
    await waitFor(() => expect(dialog.getAttribute('aria-hidden')).toBe('true'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 2000 });

    const reopened = await openDrawer();
    const panel = reopened.dialog.firstElementChild as HTMLElement;
    // RTL: drawer anchors right, so swiping right closes it.
    fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 230, clientY: 210 }] });
    await waitFor(() => expect(reopened.dialog.getAttribute('aria-hidden')).toBe('true'));
  });

  it('does not close on a vertical scroll swipe inside the drawer', async () => {
    setup();
    const { dialog } = await openDrawer();
    const panel = dialog.firstElementChild as HTMLElement;
    fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 400 }] });
    fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 190, clientY: 120 }] });
    expect(dialog.getAttribute('aria-hidden')).toBe('false');
  });
});

describe('follow-finger drawer drag', () => {
  it('tracks the finger (panel transform + backdrop opacity) and closes past the distance threshold', async () => {
    setup();
    const { dialog } = await openDrawer();
    const panel = dialog.firstElementChild as HTMLElement;
    // RTL: drawer anchors right, dragging right follows the finger.
    fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchMove(panel, { touches: [{ clientX: 220, clientY: 205 }] });
    expect(panel.style.transform).toBe('translate3d(120px, 0, 0)');
    // happy-dom reports width 0, so the 320px fallback drives interpolation.
    expect(dialog.style.opacity).toBe('0.625');
    fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 260, clientY: 205 }] });
    await waitFor(() => expect(dialog.getAttribute('aria-hidden')).toBe('true'));
    // Inline drag styles are cleared so the class transition owns the snap.
    expect(panel.style.transform).toBe('');
    expect(dialog.style.opacity).toBe('');
  });

  it('snaps back open on a short drag released back toward open, and suppresses the release click', async () => {
    setup();
    const { dialog } = await openDrawer();
    const panel = dialog.firstElementChild as HTMLElement;
    fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchMove(panel, { touches: [{ clientX: 150, clientY: 202 }] });
    expect(panel.style.transform).toBe('translate3d(50px, 0, 0)');
    fireEvent.touchMove(panel, { touches: [{ clientX: 108, clientY: 202 }] });
    fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 108, clientY: 202 }] });
    expect(dialog.getAttribute('aria-hidden')).toBe('false');
    expect(panel.style.transform).toBe('');
    // The click synthesized from that touch must not activate a nav link.
    const link = within(dialog).getByRole('link', { name: /لوحة التشغيل/ });
    fireEvent.click(link);
    expect(dialog.getAttribute('aria-hidden')).toBe('false');
  });

  it('direction-locks to vertical scrolling: no transform, drawer stays open', async () => {
    setup();
    const { dialog } = await openDrawer();
    const panel = dialog.firstElementChild as HTMLElement;
    const scroller = panel.querySelector('.scrollbar-luxury-v') as HTMLElement;
    scroller.scrollTop = 140;
    fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 400 }] });
    fireEvent.touchMove(panel, { touches: [{ clientX: 118, clientY: 300 }] });
    fireEvent.touchMove(panel, { touches: [{ clientX: 190, clientY: 180 }] });
    expect(panel.style.transform).toBe('');
    fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 190, clientY: 180 }] });
    expect(dialog.getAttribute('aria-hidden')).toBe('false');
    expect(scroller.scrollTop).toBe(140);
  });

  it('prefers-reduced-motion: no follow-finger, threshold close on release', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    setup();
    const { dialog } = await openDrawer();
    const panel = dialog.firstElementChild as HTMLElement;
    fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchMove(panel, { touches: [{ clientX: 220, clientY: 205 }] });
    expect(panel.style.transform).toBe('');
    fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 260, clientY: 205 }] });
    await waitFor(() => expect(dialog.getAttribute('aria-hidden')).toBe('true'));
  });
});

describe('same-route navigation', () => {
  it('tapping the current page closes the drawer without navigating', async () => {
    setup();
    const { dialog } = await openDrawer();
    // Pathname mock is /operations; its direct link is the current page.
    const link = within(dialog).getByRole('link', { name: /لوحة التشغيل/ });
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false); // preventDefault: no remount/flash
    await waitFor(() => expect(dialog.getAttribute('aria-hidden')).toBe('true'));
  });
});

describe('scroll-row overlay guard', () => {
  it('layout sources use no mask/fade overlays on scroll rows', () => {
    const files = [
      'MainNav.tsx',
      'TopNav.tsx',
      'AuthenticatedAppShell.tsx',
      'PartnerOnlyShell.tsx',
      'useMainScrollRestoration.ts',
      'scrollPreservation.ts',
    ];
    for (const file of files) {
      const source = readFileSync(path.join(process.cwd(), 'src/components/layout', file), 'utf8');
      expect(source, file).not.toMatch(/mask-image|mask-\[|scroll-fade/);
    }
  });
});
