import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Hotfix guard (2026-12-21): a mask-image fade on .scroll-fade-x rendered as
// solid black bands hiding POS/operations/queue scroll-row contents on
// production mobile. Scroll rows must never carry a mask/overlay again.
describe('scroll-fade-x hotfix', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');

  it('defines .scroll-fade-x without any mask gradient', () => {
    const block = css.match(/\.scroll-fade-x\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(block).not.toMatch(/linear-gradient/);
    expect(block.replace(/-?webkit-mask-image:\s*none;?/g, '').replace(/mask-image:\s*none;?/g, '')).not.toMatch(/mask-image/);
  });

  it('has no mask-image gradients anywhere in globals.css', () => {
    expect(css).not.toMatch(/mask-image:\s*linear-gradient/);
    expect(css).not.toMatch(/-webkit-mask-image:\s*linear-gradient/);
  });
});
