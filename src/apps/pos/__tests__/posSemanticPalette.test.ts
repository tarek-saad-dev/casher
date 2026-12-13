import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEME_TOKENS } from '@/lib/theme';

const files = [
  "src/components/pos/AddonTransferInbox.tsx",
  "src/components/pos/BarberHandoffInbox.tsx",
  "src/components/pos/ClientVouchersModal.tsx",
  "src/components/pos/AttendancePanelModal.tsx",
  "src/components/pos/CustomerRecentSales.tsx",
  "src/components/pos/CustomerVisitSummary.tsx",
  "src/components/pos/ServiceGrid.tsx",
  "src/components/pos/TeamAttendanceDrawer.tsx",
  "src/components/pos/TeamAttendanceWidget.tsx",
  "src/components/pos/mobile/MobilePosHeader.tsx",
  "src/components/pos/BarberGrid.tsx"
];

function luminance(hex: string): number {
  const values = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
}
describe('POS semantic palette', () => {
  it('keeps legacy Tailwind hue utilities out of audited POS components', () => {
    for (const path of files) {
      const source = readFileSync(join(process.cwd(), path), 'utf8');
      expect(source, path).not.toMatch(/(?:bg|text|border|ring)-(?:slate|gray|zinc|neutral|stone|blue|cyan|teal|pink|rose|red|orange|amber|violet|purple|indigo|emerald|green|white|sky|yellow)(?:-\d+|\/\d+|\b)/);
    }
  });
  for (const mode of ['light', 'dark'] as const) {
    it(`uses readable semantic pairs in ${mode}`, () => {
      const t = THEME_TOKENS[mode];
      const pairs = [
        ['--warning', '--warning-soft'], ['--success', '--success-soft'],
        ['--destructive', '--destructive-soft'], ['--info', '--info-soft'],
        ['--brand', '--brand-soft'], ['--foreground', '--surface-muted'],
        ['--foreground', '--primary-soft'], ['--primary-foreground', '--primary'],
      ] as const;
      for (const [fg, bg] of pairs) {
        const a = luminance(t[fg]), b = luminance(t[bg]);
        expect((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05), fg + ' on ' + bg).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
