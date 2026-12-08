import { describe, expect, it } from 'vitest';
import { DRVO_MIGRATIONS, assertDrvoMigrationManifestValid } from '../migrations';
import { isAcceptedChecksum } from '../checksum';
import { inspectBookingAttributionRegistry, planBookingAttributionStaging } from '../booking-attribution-registry';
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

describe('read-only staging approval plan', () => {
  const candidate = DRVO_MIGRATIONS[38]!;
  const ledger = STAGING_LEDGER_001_038;
  it('reports one pending exact candidate and canonical manifest digest', () => {
    const plan = planBookingAttributionStaging(DRVO_MIGRATIONS, ledger, candidate, 'absent');
    expect(plan).toMatchObject({readyForApproval:true,alreadyApplied:false,highestRisk:'MEDIUM',requiresBackup:true,
      pending:[{id:39,key:candidate.migrationKey,checksum:candidate.checksum}],schemaState:'absent'});
    expect(plan.manifestDigest).toMatch(/^[a-f0-9]{64}$/);
  });
  it('refuses missing predecessors, checksum drift, duplicate or conflicting IDs', () => {
    for (const rows of [ledger.slice(1), [{...ledger[0]!,checksum:'0'.repeat(64)},...ledger.slice(1)],
      [...ledger,ledger[0]!], [{...ledger[0]!,id:39},...ledger.slice(1)]]) {
      expect(planBookingAttributionStaging(DRVO_MIGRATIONS, rows, candidate, 'absent').readyForApproval).toBe(false);
    }
  });
  it('refuses a schema-only orphan and recognizes exact applied state only with schema', () => {
    expect(planBookingAttributionStaging(DRVO_MIGRATIONS, ledger, candidate, 'compatible').readyForApproval).toBe(false);
    expect(planBookingAttributionStaging(DRVO_MIGRATIONS, ledger, candidate, 'incompatible').readyForApproval).toBe(false);
    const applied = [...ledger,{id:39,key:candidate.migrationKey,checksum:candidate.checksum}];
    expect(planBookingAttributionStaging(DRVO_MIGRATIONS, applied, candidate, 'compatible')).toMatchObject({alreadyApplied:true,readyForApproval:false,pending:[]});
    expect(planBookingAttributionStaging(DRVO_MIGRATIONS, applied, candidate, 'absent').alreadyApplied).toBe(false);
  });
});
