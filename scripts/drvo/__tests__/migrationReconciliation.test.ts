import { describe, expect, it } from 'vitest';
import { DRVO_MIGRATIONS, assertDrvoMigrationManifestValid } from '../migrations';
import { isAcceptedChecksum } from '../checksum';
import { inspectBookingAttributionRegistry } from '../booking-attribution-registry';
import { STAGING_LEDGER_001_038 } from './fixtures/stagingLedger001038';

describe('canonical migration reconciliation (captured staging metadata only)', () => {
  it('matches 38 staged identities and admits 039 only with its exact applied identity', () => {
    assertDrvoMigrationManifestValid();
    expect(DRVO_MIGRATIONS).toHaveLength(39);
    expect(STAGING_LEDGER_001_038).toHaveLength(38);
    for (const row of STAGING_LEDGER_001_038) {
      const definition = DRVO_MIGRATIONS[row.id - 1];
      expect(definition?.migrationId).toBe(row.id);
      expect(definition?.migrationKey).toBe(row.key);
      expect(isAcceptedChecksum(definition!, row.checksum), 'checksum '+row.id).toBe(true);
    }
    const candidate = DRVO_MIGRATIONS[38]!;
    expect(candidate.migrationId).toBe(39);
    expect(candidate.migrationKey).toBe('booking-marketing-attribution');
    expect(candidate.checksum).toBe('10703f45494db19ce2913b8833157a26139acf1ccb457765099c50300dc26947');
    expect(candidate.control.requiresBackup).toBe(true);
    const plan = inspectBookingAttributionRegistry(DRVO_MIGRATIONS, STAGING_LEDGER_001_038, candidate);
    expect(plan).toEqual({ready:false, blockers:['missing-applied:39','candidate-not-exactly-applied']});
    const syntheticApplied = [...STAGING_LEDGER_001_038, {id:39,key:candidate.migrationKey,checksum:candidate.checksum}];
    expect(inspectBookingAttributionRegistry(DRVO_MIGRATIONS, syntheticApplied, candidate)).toEqual({ready:true,blockers:[]});
  });
});
