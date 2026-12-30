import { describe, expect, it } from 'vitest';
import { DRVO_MIGRATIONS, assertDrvoMigrationManifestValid } from '../migrations';
import { isAcceptedChecksum } from '../checksum';
import { STAGING_LEDGER_001_038 } from './fixtures/stagingLedger001038';

// Production applied 030 as agent-tool-storage (#613) and 031 as agent-tool-actor (#666), so the unified referral set that staging
// recorded as 030-038 now carries 040-048. The SQL is unchanged, so every checksum must still match;
// only the identity moves. Staging's ledger rows 030-038 need the same +10 remap before the gate runs.
const MOVED_BY_TEN = new Set([
  'partners-financial-overrides',
  'pos-sale-invoice-history',
  'cut-club-member-moderation',
  'referral-program-drafts',
  'referral-program-lifecycle',
  'referral-program-allocation',
  'referral-program-vouchers',
  'referral-program-credit',
  'referral-credit-restoration',
]);

describe('canonical migration reconciliation (captured staging metadata only)', () => {
  it('keeps every staged identity and checksum, with the referral set moved from 030-038 to 040-048', () => {
    assertDrvoMigrationManifestValid();
    // 40 from the reconciled set plus 049 cut-club-reward-command, 050 cut-club-reward-pricing-v2, 051 cut-club-mystery-box
    // 052 cut-club-referral-tree, 053 manual-only accounting bundle 054 booking-offers, 055 employee-expense-policy, 056 branch-day-hours, 057 appointment-change-log, 058 booking-offer-events, 059 cut-pass, 060 cut-club-schools, 061 cut-store-commerce, 062 category-bilingual-names, 063 booking-recommendation-rank, 064 booking-barber-display-names, 065 cut-store-salon-link, 066 cut-pass-requests and 067 historical-deduction-47302-event (not part of captured staging ledger).
    expect(DRVO_MIGRATIONS).toHaveLength(62);
    expect(DRVO_MIGRATIONS[45]?.migrationKey).toBe('booking-offers');
    expect(DRVO_MIGRATIONS[46]?.migrationKey).toBe('employee-expense-policy');
    expect(DRVO_MIGRATIONS[47]?.migrationKey).toBe('branch-day-hours');
    expect(DRVO_MIGRATIONS[48]?.migrationKey).toBe('appointment-change-log');
    expect(DRVO_MIGRATIONS[49]?.migrationKey).toBe('booking-offer-events');
    expect(DRVO_MIGRATIONS[50]?.migrationKey).toBe('cut-pass');
    expect(DRVO_MIGRATIONS[51]?.migrationKey).toBe('cut-club-schools');
    expect(DRVO_MIGRATIONS[52]?.migrationKey).toBe('cut-store-commerce');
    expect(DRVO_MIGRATIONS[53]?.migrationKey).toBe('category-bilingual-names');
    expect(DRVO_MIGRATIONS[54]?.migrationKey).toBe('booking-recommendation-rank');
    expect(DRVO_MIGRATIONS[55]?.migrationKey).toBe('booking-barber-display-names');
    expect(DRVO_MIGRATIONS[56]?.migrationKey).toBe('cut-store-salon-link');
    expect(DRVO_MIGRATIONS[57]?.migrationKey).toBe('cut-pass-requests');
    expect(DRVO_MIGRATIONS[58]?.migrationKey).toBe('historical-deduction-47302-event');
    expect(DRVO_MIGRATIONS[59]?.migrationKey).toBe('partner-management-fee');
    expect(DRVO_MIGRATIONS[60]?.migrationKey).toBe('queue-ticket-duration');
    expect(DRVO_MIGRATIONS[61]?.migrationKey).toBe('unified-employee-expense-evidence');
    expect(DRVO_MIGRATIONS[40]?.migrationKey).toBe('cut-club-reward-command');
    expect(DRVO_MIGRATIONS[41]?.migrationKey).toBe('cut-club-reward-pricing-v2');
    expect(DRVO_MIGRATIONS[42]?.migrationKey).toBe('cut-club-mystery-box');
    expect(DRVO_MIGRATIONS[43]?.migrationKey).toBe('cut-club-referral-tree');
    expect(STAGING_LEDGER_001_038).toHaveLength(38);
    for (const row of STAGING_LEDGER_001_038) {
      const definition = DRVO_MIGRATIONS.find((m) => m.migrationKey === row.key);
      const expectedId = MOVED_BY_TEN.has(row.key) ? row.id + 10 : row.id;
      expect(definition?.migrationId, 'id ' + row.key).toBe(expectedId);
      expect(isAcceptedChecksum(definition!, row.checksum), 'checksum ' + row.key).toBe(true);
    }
    expect([...MOVED_BY_TEN].every((key) => STAGING_LEDGER_001_038.some((row) => row.key === key))).toBe(true);
    expect(DRVO_MIGRATIONS.find((m) => m.migrationId === 30)?.migrationKey).toBe('agent-tool-storage');
    expect(DRVO_MIGRATIONS.find((m) => m.migrationId === 31)?.migrationKey).toBe('agent-tool-actor');
    for (const reserved of [32, 33, 34, 35, 36, 37, 38, 39]) {
      expect(DRVO_MIGRATIONS.some((m) => m.migrationId === reserved)).toBe(false);
    }
  });
});
