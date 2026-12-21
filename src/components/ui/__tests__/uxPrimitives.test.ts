import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keyboardInsetFromViewport, toastBottomStyle } from '@/components/ui/toast';

// UX perfection pass guards: smoothness details that are easy to regress
// silently (toast under the bottom bar/keyboard, dead checkbox focus ring,
// button width jump while pending, global smooth-scroll breaking routing).
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

describe('keyboard inset', () => {
  it('reports the keyboard height when the visual viewport shrinks', () => {
    expect(keyboardInsetFromViewport(800, 500, 0)).toBe(300);
    expect(keyboardInsetFromViewport(800, 500, 120)).toBe(180);
  });

  it('ignores browser-chrome wobble and closed keyboards', () => {
    expect(keyboardInsetFromViewport(800, 800, 0)).toBe(0);
    expect(keyboardInsetFromViewport(800, 760, 0)).toBe(0);
  });

  it('toast sits above the bottom bar, or above the keyboard when open', () => {
    expect(String(toastBottomStyle(0).bottom)).toContain('--app-bottom-bar-height');
    expect(String(toastBottomStyle(300).bottom)).toContain('300px');
  });
});

describe('global CSS foundations', () => {
  const css = read('src/app/globals.css');

  it('defines bottom-bar and keyboard insets, mobile-scoped bar height', () => {
    expect(css).toContain('--app-bottom-bar-height: 0px');
    expect(css).toMatch(/max-width: 767px\) \{\s*:root \{ --app-bottom-bar-height:/);
    expect(css).toContain('env(keyboard-inset-height');
  });

  it('keeps iOS zoom guard, tap highlight and touch-action', () => {
    expect(css).toContain('font-size: 16px !important');
    expect(css).toContain('-webkit-tap-highlight-color: transparent');
    expect(css).toContain('touch-action: manipulation');
  });

  it('does not enable global smooth scrolling (breaks scroll restoration)', () => {
    expect(css).not.toMatch(/html \{[^}]*scroll-behavior: smooth/);
  });

  it('reduced motion still kills animation/transition/scroll smoothing', () => {
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('scroll-behavior: auto !important');
  });
});

describe('primitive smoothness contracts', () => {
  it('button pending spinner overlays instead of changing button width', () => {
    const button = read('src/components/ui/button.tsx');
    expect(button).toContain('absolute top-1/2 left-1/2');
    expect(button).toContain('loading && "invisible"');
    expect(button).toContain('active:scale-[0.98]');
    expect(button).toContain('touch-manipulation');
  });

  it('checkbox ring/disabled state come from the sr-only input', () => {
    const checkbox = read('src/components/ui/checkbox.tsx');
    expect(checkbox).toContain('has-[:focus-visible]:ring-3');
    expect(checkbox).toContain('has-[:disabled]:opacity-50');
  });

  it('menus zoom from the trigger and keep off the screen edges', () => {
    expect(read('src/components/ui/dropdown-menu.tsx')).toContain(
      '--radix-dropdown-menu-content-transform-origin',
    );
    expect(read('src/components/ui/dropdown-menu.tsx')).toContain('collisionPadding = 8');
    expect(read('src/components/ui/select.tsx')).toContain(
      '--radix-select-content-transform-origin',
    );
    expect(read('src/components/ui/select.tsx')).toContain('collisionPadding = 8');
  });

  it('tab strip is momentum-scrollable without a visible scrollbar', () => {
    const tabs = read('src/components/ui/tabs.tsx');
    expect(tabs).toContain('scrollbar-none');
    expect(tabs).toContain('overscroll-x-contain');
    expect(tabs).toContain('scrollIntoView');
  });

  it('skeleton respects reduced motion explicitly', () => {
    expect(read('src/components/ui/skeleton.tsx')).toContain(
      'motion-reduce:animate-none',
    );
  });
});
