import { describe, expect, it } from 'vitest';
import { DRVO_MIGRATIONS, assertDrvoMigrationManifestValid } from '../migrations';
import { isAcceptedChecksum } from '../checksum';
import { STAGING_LEDGER_001_038 } from './fixtures/stagingLedger001038';

describe('canonical migration reconciliation (captured staging metadata only)', () => {
  it('has 38 contiguous definitions, matching all staged identities and immutable checksums', () => {
    assertDrvoMigrationManifestValid();
    expect(DRVO_MIGRATIONS).toHaveLength(38);
    expect(STAGING_LEDGER_001_038).toHaveLength(38);
    for (const row of STAGING_LEDGER_001_038) {
      const definition = DRVO_MIGRATIONS[row.id - 1];
      expect(definition?.migrationId).toBe(row.id);
      expect(definition?.migrationKey).toBe(row.key);
      expect(isAcceptedChecksum(definition!, row.checksum), 'checksum '+row.id).toBe(true);
    }
    expect(DRVO_MIGRATIONS.some(m=>m.migrationId===39)).toBe(false);
  });
});
