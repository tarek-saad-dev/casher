import { isAcceptedChecksum } from './checksum';
import type { AppliedDrvoMigrationRow, DrvoMigrationDefinition } from './types';
import { buildDrvoProductionMigrationPlan } from './migration-control';

type Definition = Pick<DrvoMigrationDefinition, 'migrationId' | 'migrationKey' | 'checksum' | 'legacyChecksums'>;
type Row = { id: number; key: string; checksum: string };

/** Read-only staging admission. A provisional definition is not a registered migration. */
export function inspectBookingAttributionRegistry(
  manifest: readonly Definition[], rows: readonly Row[], candidate: Definition,
): { ready: boolean; blockers: string[] } {
  const blockers = new Set<string>();
  const definitionsById = new Map(manifest.map(m => [m.migrationId, m]));
  const definitionsByKey = new Map(manifest.map(m => [m.migrationKey, m]));
  const rowsById = new Map(rows.map(r => [r.id, r]));
  const rowsByKey = new Map(rows.map(r => [r.key, r]));
  if (definitionsById.size !== manifest.length || definitionsByKey.size !== manifest.length) blockers.add('duplicate-manifest-identity');
  if (rowsById.size !== rows.length || rowsByKey.size !== rows.length) blockers.add('duplicate-ledger-identity');
  const registered = definitionsById.get(candidate.migrationId);
  if (!registered || registered.migrationKey !== candidate.migrationKey ||
      registered.checksum !== candidate.checksum) blockers.add('candidate-not-canonically-registered');

  // Do not waive gaps for this acceptance: all preceding immutable migrations
  // must have been reconciled in the central manifest before candidate activation.
  for (let id = 1; id <= candidate.migrationId; id++) {
    const definition = definitionsById.get(id);
    const row = rowsById.get(id);
    if (!definition) blockers.add('manifest-gap:' + id);
    if (!row) blockers.add('missing-applied:' + id);
  }
  for (const row of rows) {
    const definition = definitionsById.get(row.id);
    if (!definition || definition.migrationKey !== row.key) {
      blockers.add('unknown-or-conflicting-applied:' + row.id);
      continue;
    }
    if (!isAcceptedChecksum(definition, row.checksum)) blockers.add('checksum-mismatch:' + row.id);
  }
  const applied = rowsById.get(candidate.migrationId);
  if (!applied || applied.key !== candidate.migrationKey || applied.checksum !== candidate.checksum) {
    blockers.add('candidate-not-exactly-applied');
  }
  return { ready: blockers.size === 0, blockers: [...blockers] };
}

/** Staging-only review summary, using the canonical planning algorithm.
 * No SQL, no approval and no execution. The strict identity gate is additional
 * to the existing planner's key/checksum comparison.
 */
export function planBookingAttributionStaging(
  manifest: DrvoMigrationDefinition[], rows: readonly Row[], candidate: Definition,
  schemaState: 'absent' | 'compatible' | 'incompatible',
) {
  // The central planner consumes only identity and checksum. The remaining
  // fields below are deliberately unused synthetic metadata, not ledger facts.
  const appliedRows: AppliedDrvoMigrationRow[] = rows.map(row => ({
    MigrationId: row.id, MigrationKey: row.key, Checksum: row.checksum,
    Name: row.key, AppliedAtUtc: new Date(0), AppCommitSha: null, ExecutionMs: 0,
  }));
  const plan = buildDrvoProductionMigrationPlan({ migrations: manifest, appliedRows });
  const admission = inspectBookingAttributionRegistry(manifest, rows, candidate);
  const pending = plan.pending.map(item => ({id:item.migrationId,key:item.migrationKey,checksum:item.checksum}));
  const candidateOnlyPending = pending.length === 1 &&
    pending[0]!.id === candidate.migrationId &&
    pending[0]!.key === candidate.migrationKey &&
    pending[0]!.checksum === candidate.checksum;
  const expected = ['missing-applied:' + candidate.migrationId, 'candidate-not-exactly-applied'];
  const onlyExpectedBlockers = admission.blockers.length === expected.length &&
    expected.every(blocker => admission.blockers.includes(blocker));
  return {
    manifestDigest: plan.manifestDigest, pending, highestRisk: plan.highestRisk,
    requiresBackup: plan.requiresBackup, schemaState,
    // An already-present column with missing ledger is a separate reconciliation.
    readyForApproval: plan.ok && candidateOnlyPending && onlyExpectedBlockers && schemaState === 'absent',
    alreadyApplied: plan.ok && pending.length === 0 && admission.ready && schemaState === 'compatible',
    blockers: admission.blockers,
  };
}
