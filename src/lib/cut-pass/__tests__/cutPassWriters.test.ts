import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Both sale writers must run CUT PASS inside the sale transaction. Production runs the extracted
// POS writer (pos rollout = extracted); the in-route writer is the rollback path.
const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');

describe('CUT PASS is wired into every sale writer', () => {
  for (const file of ['src/apps/pos/internal/legacySaleCreateAdapter.ts', 'src/lib/sales/legacyRouteSaleCreate.ts']) {
    it(file, () => {
      const src = read(file);
      expect(src).toContain('cutPassUnitIds?: number[]');
      expect(src).toContain("await import('@/lib/cut-pass/saleTransaction')");
      expect(src).toContain('await applyCutPassOnNewSale(transaction,');
      expect(src).toContain('unitIds: input.cutPassUnitIds ?? []');
      // Runs after the sale lines exist and before the transaction can commit.
      expect(src.indexOf('applyCutPassOnNewSale(transaction')).toBeGreaterThan(src.indexOf('enqueueTargetRecalcFromInvoiceSnapshots({'));
    });
  }
  it('the route passes the parsed visits to the writer it picks', () => {
    const src = read('src/app/api/sales/route.ts');
    expect(src).toMatch(/cutPassUnitIds,\n/);
    expect(src).toContain('? await createSale(saleInput)');
  });
});
