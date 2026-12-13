import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEME_TOKENS } from '@/lib/theme';

const paths = [
  "src/components/layout/TopNav.tsx",
  "src/components/layout/WhatsAppAttentionProvider.tsx",
  "src/components/session/OperationalMobileSheet.tsx",
  "src/components/session/CloseDayModal.tsx",
  "src/components/session/DayRolloverModal.tsx"
];
describe('navigation shell semantic palette', () => {
  it('uses central theme tokens instead of legacy hue and neon styling', () => {
    for (const path of paths) {
      const source = readFileSync(join(process.cwd(), path), 'utf8');
      expect(source, path).not.toMatch(/(?:bg|text|border|ring|fill)-(?:slate|gray|zinc|neutral|stone|blue|cyan|teal|pink|rose|red|orange|amber|violet|purple|indigo|emerald|green|white|sky|yellow)(?:-\d+|\/\d+|\b)|#[0-9a-f]{6}\b|rgba?\(/i);
      for (const [, token] of source.matchAll(/var\((--[a-z-]+)\)/g)) {
        // Layout safe-area variables are geometry, not palette tokens.
        if (['--app-safe-area-bottom', '--app-safe-area-left'].includes(token)) continue;
        expect(THEME_TOKENS.light, path).toHaveProperty(token);
        expect(THEME_TOKENS.dark, path).toHaveProperty(token);
      }
    }
  });
});
