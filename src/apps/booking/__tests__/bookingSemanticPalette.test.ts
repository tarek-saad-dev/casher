import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEME_TOKENS } from '@/lib/theme';

const paths = [
  "src/app/bookings/[id]/page.tsx",
  "src/components/bookings/CreateBookingModal.tsx",
  "src/components/queue/QueueTicketCreatedModal.tsx",
  "src/app/bookings/new/page.tsx"
];

describe('booking and queue semantic palette', () => {
  it('uses theme tokens for screen surfaces and controls, excluding printed ticket artwork', () => {
    for (const path of paths) {
      const source = readFileSync(join(process.cwd(), path), 'utf8');
      expect(source, path).not.toMatch(/(?:bg|text|border|ring|placeholder)-(?:slate|gray|zinc|neutral|stone|blue|cyan|teal|pink|rose|red|orange|amber|violet|purple|indigo|emerald|green|white|sky|yellow)(?:-\d+|\/\d+|\b)|#[0-9a-f]{3,8}\b|rgba?\(/i);
      expect(source, path).not.toMatch(/\$\{(?:cfg\.color|color)\}[0-9a-f]{2}/i);
      for (const [, token] of source.matchAll(/var\((--[a-z-]+)\)/g)) {
        expect(THEME_TOKENS.light, path).toHaveProperty(token);
        expect(THEME_TOKENS.dark, path).toHaveProperty(token);
      }
    }
  });
});
