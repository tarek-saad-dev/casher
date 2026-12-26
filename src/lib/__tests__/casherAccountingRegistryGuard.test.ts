import {describe,it,expect,vi} from 'vitest';
import {runDrvoMigrationsCore} from '../../../scripts/drvo/runner';
import {casherAccountingAdditiveMigration} from '../../../scripts/drvo/migrations/053-casher-accounting-additive';
import {computeDrvoMigrationManifestDigest} from '../../../scripts/drvo/migration-control';
import {DRVO_MIGRATIONS,assertDrvoMigrationManifestValid} from '../../../scripts/drvo/migrations/index';
import type {ConnectionPool} from 'mssql';
describe('accounting registered migration release guard',()=>{
 it('emits source-only registry manifest for independent metadata reader',()=>{
  const definitions=DRVO_MIGRATIONS.map(m=>({migrationId:m.migrationId,migrationKey:m.migrationKey,name:m.name,dependencies:[...m.dependencies],checksum:m.checksum,control:{kind:m.control.kind,risk:m.control.risk,requiresBackup:m.control.requiresBackup,...(m.control.requiresManualApproval?{requiresManualApproval:true}:{}),lockProfile:m.control.lockProfile,rollbackStrategy:m.control.rollbackStrategy}}));
  const manifestDigest=computeDrvoMigrationManifestDigest(DRVO_MIGRATIONS);
  const legacyChecksums=Object.fromEntries(DRVO_MIGRATIONS.filter(m=>m.legacyChecksums?.length).map(m=>[m.migrationKey,m.legacyChecksums]));
  console.log('ACCOUNTING_REGISTRY_MANIFEST_JSON='+JSON.stringify({manifestDigest,definitions,legacyChecksums}));
  expect(definitions.filter(d=>d.migrationId===53)).toEqual([expect.objectContaining({migrationKey:'casher-accounting-additive-v1',checksum:casherAccountingAdditiveMigration.checksum,control:expect.objectContaining({requiresManualApproval:true,requiresBackup:true,risk:'HIGH'})})]);
 });

 it('registers one exact high-risk manual migration after 52',()=>{assertDrvoMigrationManifestValid();const accountingIndex=DRVO_MIGRATIONS.findIndex(m=>m.migrationId===53);expect(accountingIndex).toBeGreaterThan(0);expect(DRVO_MIGRATIONS[accountingIndex-1]?.migrationId).toBe(52);expect(DRVO_MIGRATIONS[accountingIndex]).toBe(casherAccountingAdditiveMigration);expect(casherAccountingAdditiveMigration).toMatchObject({migrationId:53,control:{requiresManualApproval:true,requiresBackup:true,risk:'HIGH'}})});
 it('ordinary rollout refuses pending manual schema before any migration execution or record',async()=>{
  const apply=vi.fn(),record=vi.fn(),ensure=vi.fn(async()=>{});const migration={...casherAccountingAdditiveMigration,dependencies:[],apply};
  await expect(runDrvoMigrationsCore({pool:{} as ConnectionPool,migrations:[migration],registry:{ensure,list:async()=>[],record},opts:{allowProduction:true},databaseName:'last132'})).rejects.toThrow('Pending manual migration');
  expect(ensure).not.toHaveBeenCalled();expect(apply).not.toHaveBeenCalled();expect(record).not.toHaveBeenCalled();
 });
 it('ordinary rollout verifies registered schema before skipping and fails if proof missing',async()=>{
  const verify=vi.fn(async()=>({ok:false,failures:['missing receipt']})),apply=vi.fn(),record=vi.fn();
  const migration={...casherAccountingAdditiveMigration,dependencies:[],verify,apply};
  const row={MigrationId:53,MigrationKey:migration.migrationKey,Name:migration.name,Checksum:migration.checksum,AppliedAtUtc:new Date(),AppCommitSha:null,ExecutionMs:0};
  await expect(runDrvoMigrationsCore({pool:{} as ConnectionPool,migrations:[migration],registry:{ensure:async()=>{},list:async()=>[row],record},opts:{allowProduction:true},databaseName:'last132'})).rejects.toThrow('Registered manual migration readiness failed');
  expect(verify).toHaveBeenCalledOnce();expect(apply).not.toHaveBeenCalled();expect(record).not.toHaveBeenCalled();
 });
});
