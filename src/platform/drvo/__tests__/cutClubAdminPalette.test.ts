import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const paths = [
  "src/app/admin/cut-club/analytics/page.tsx",
  "src/app/admin/cut-club/inventory/page.tsx",
  "src/app/admin/cut-club/member-review/page.tsx",
  "src/app/admin/cut-club/member-support/page.tsx",
  "src/app/admin/cut-club/mystery-boxes/page.tsx",
  "src/app/admin/cut-club/page.tsx",
  "src/app/admin/cut-club/referrals/page.tsx",
  "src/app/admin/cut-club/settings/page.tsx",
  "src/app/admin/cut-club/store/page.tsx",
  "src/app/admin/cut-club/tiers/page.tsx",
  "src/app/admin/cut-club/transactions/page.tsx",
  "src/app/admin/loyalty/page.tsx",
  "src/components/cut-club/EmptyState.tsx",
  "src/components/cut-club/LoadingSkeleton.tsx",
  "src/components/cut-club/PageHeader.tsx",
  "src/components/cut-club/PremiumCard.tsx",
  "src/components/cut-club/StatCard.tsx",
  "src/components/cut-club/TierBadge.tsx"
];

describe('CUT CLUB admin semantic palette', () => {
  it('keeps migrated screens free of fixed legacy hue utilities', () => {
    for (const path of paths) {
      const source = readFileSync(join(process.cwd(), path), 'utf8');
      expect(source, path).not.toMatch(/(?:bg|text|border|ring|from|via|to|fill|stroke|placeholder|outline|shadow)-(?:slate|gray|zinc|neutral|stone|blue|cyan|teal|pink|rose|red|orange|amber|violet|purple|indigo|emerald|green|white|sky|yellow)(?:-\d+|\/\d+|\b)|(?:bg|text|border|from|to|via)-\[#[0-9a-f]{3,8}\]|rgba?\(/i);
    }
  });
  it('uses semantic foregrounds on membership actions and warning panels', () => {
    const review = readFileSync(join(process.cwd(), paths[2]), 'utf8');
    const support = readFileSync(join(process.cwd(), paths[3]), 'utf8');
    expect(review).toContain('bg-warning-soft');
    expect(review).toContain('text-primary-foreground');
    expect(support).toContain('text-destructive-foreground');
  });
});
