#!/usr/bin/env npx tsx
import path from 'path';
import {createHash} from 'node:crypto';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });

const moduleWithLoad = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalModuleLoad = moduleWithLoad._load;
moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalModuleLoad.call(moduleWithLoad, request, parent, isMain);
};

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function requireSha(value: string | undefined, label: string): string {
  if (!value || !/^[a-f0-9]{40}$/i.test(value)) {
    throw new Error(`${label} must be a full 40-character git SHA.`);
  }
  return value.toLowerCase();
}

function parseMigrationKeys(value: string | undefined): string[] {
  if (!value) return [];
  const keys = value.split(',').map((v) => v.trim()).filter(Boolean);
  if (keys.some((key) => !/^[a-z0-9-]+$/.test(key))) {
    throw new Error('approved-migrations contains an invalid migration key.');
  }
  return keys;
}

async function main() {
  const mode = argValue('mode');
  if (mode !== 'plan' && mode !== 'apply') {
    throw new Error('--mode must be plan or apply.');
  }

  const approvedSha = requireSha(argValue('approved-sha'), 'approved-sha');
  const sourceSha = requireSha(process.env.SOURCE_COMMIT_SHA, 'SOURCE_COMMIT_SHA');
  if (sourceSha !== approvedSha) {
    throw new Error(`Approved SHA mismatch: approved=${approvedSha} source=${sourceSha}`);
  }

  const { getCurrentDbTarget, getLocalPool, closePool } = await import('../../src/lib/db');
  const { DRVO_MIGRATIONS, assertDrvoMigrationManifestValid } = await import('./migrations/index');
  const { listAppliedDrvoMigrations } = await import('./registry');
  const { buildDrvoProductionMigrationPlan, assertApprovedDrvoProductionPlan, assertProductionMigrationLocalTarget } =
    await import('./migration-control');
  const { runDrvoMigrations, PRODUCTION_DB } = await import('./runner');

  assertDrvoMigrationManifestValid();

  try {
    // Never trigger the generic cloud pool's automatic pages/roles registry sync.
    assertProductionMigrationLocalTarget(getCurrentDbTarget());
    const pool = await getLocalPool();
    const dbResult = await pool.request().query('SELECT DB_NAME() AS db;');
    const database = String(dbResult.recordset[0]?.db ?? '');
    if (database !== PRODUCTION_DB) {
      throw new Error(`Production migration control refuses DB_NAME()="${database}".`);
    }

    const appliedRows = await listAppliedDrvoMigrations(pool);
    const plan = buildDrvoProductionMigrationPlan({
      migrations: DRVO_MIGRATIONS,
      appliedRows,
    });

    const accountingPending=plan.pending.some(m=>m.migrationKey==='casher-accounting-additive-v1');
    if(mode==='plan'&&accountingPending)throw Error('Accounting PLAN requires the dedicated metadata-only infrastructure operator; privileged app route disallowed');
    const {loadAccountingBundle,planAccountingBundle}=await import('./casher-accounting-bundle-core');
    const bundle=accountingPending?loadAccountingBundle(path.resolve(__dirname,'../..'),approvedSha):null;
    const accountingPlan=bundle?await planAccountingBundle(pool,bundle,'production'):null;
    if (mode === 'plan') {
      console.log(JSON.stringify({
        mode,
        approvedSha,
        database,
        plan,
        accountingPlan,
        // Help operators reconcile unknownApplied / checksum mismatches.
        applied: appliedRows.map((row) => ({
          migrationId: row.MigrationId,
          migrationKey: row.MigrationKey,
          checksum: row.Checksum,
          appliedAtUtc: row.AppliedAtUtc,
        })),
      }, null, 2));
      return;
    }

    const approvedManifestDigest = argValue('approved-manifest-digest') ?? '';
    if (!/^[a-f0-9]{64}$/i.test(approvedManifestDigest)) {
      throw new Error('approved-manifest-digest must be a SHA-256 hex digest.');
    }

    const approvedMigrationKeys = parseMigrationKeys(argValue('approved-migrations'));
    const backupReference = argValue('backup-reference')?.trim() || null;
    const approvalRef = argValue('approval-ref')?.trim() || null;
    if (!approvalRef) {
      throw new Error('approval-ref is required for production apply.');
    }

    assertApprovedDrvoProductionPlan({
      plan,
      approvedManifestDigest: approvedManifestDigest.toLowerCase(),
      approvedMigrationKeys,
      backupReference,
    });

    let accountingBundleApproval:import('./casher-accounting-bundle-core').BundleApproval|undefined;
    if(accountingPending){
      if(plan.pending.length!==1||!accountingPlan||!bundle)throw Error('Accounting approval requires this one pending migration only; resolve other pending migrations separately');
      accountingBundleApproval={
        approvedSha,approvedManifestDigest:argValue('accounting-manifest-digest')??'',
        approvedPlanDigest:argValue('accounting-plan-digest')??'',approvalRef,
        backupRef:backupReference??'',restoreVerifiedRef:argValue('restore-verified-reference')??'',
      };
      const {validateBundleApproval}=await import('./casher-accounting-bundle-core');
      validateBundleApproval(bundle,accountingBundleApproval);
      const {requireTrustedAccountingRecovery}=await import('./accounting-recovery-receipt');
      const registeredRowsDigest=createHash('sha256').update(JSON.stringify([...appliedRows].sort((a,b)=>a.MigrationId-b.MigrationId).map(({MigrationId,MigrationKey,Checksum})=>({MigrationId,MigrationKey,Checksum}))),'utf8').digest('hex');
      requireTrustedAccountingRecovery(accountingBundleApproval,{registryManifestDigest:approvedManifestDigest.toLowerCase(),registeredRowsDigest});
      if(accountingPlan.status==='blocked'||(accountingPlan.status==='ready-to-apply'&&accountingPlan.planDigest!==accountingBundleApproval.approvedPlanDigest))
        throw Error('Exact accounting PLAN changed or blocked');
    }
    const runReport = await runDrvoMigrations(pool, {
      allowProduction: true,
      appCommitSha: approvedSha,
      approvalRef,
      backupRef: backupReference,
      accountingBundleApproval,
    });

    const afterRows = await listAppliedDrvoMigrations(pool);
    const afterPlan = buildDrvoProductionMigrationPlan({
      migrations: DRVO_MIGRATIONS,
      appliedRows: afterRows,
    });

    if (!runReport.ok || !afterPlan.ok || afterPlan.pending.length !== 0) {
      throw new Error('Post-migration verification did not reach a clean migration state.');
    }

    console.log(JSON.stringify({
      mode,
      approvedSha,
      database,
      approvalRef,
      backupReference,
      before: plan,
      runReport,
      after: afterPlan,
      ok: true,
    }, null, 2));
  } finally {
    await closePool();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
