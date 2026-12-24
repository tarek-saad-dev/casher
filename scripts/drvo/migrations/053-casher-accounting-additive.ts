import path from 'node:path';
import {sha256Hex} from '../checksum';
import {loadAccountingBundle,planAccountingBundle,applyAccountingBundle} from '../casher-accounting-bundle-core';
import type {DrvoMigrationDefinition,DrvoMigrationContext} from '../types';
import {PRODUCTION_DB} from '../types';
const root=path.resolve(__dirname,'../../..');
const sentinel='0'.repeat(40);
const bundleFiles=loadAccountingBundle(root,sentinel).files.map(({path,kind,sha256})=>({path,kind,sha256}));
export const ACCOUNTING_MIGRATION_KEY='casher-accounting-additive-v1';
export async function verifyRegisteredAccounting(ctx:DrvoMigrationContext){
 try {
  const initial=await planAccountingBundle(ctx.pool,loadAccountingBundle(root,sentinel),'production');
  if(initial.status!=='already-applied'||!initial.receipt)throw Error('Missing reviewed accounting receipt');
  const receipt=initial.receipt;
  const original=loadAccountingBundle(root,receipt.SourceSha);
  if(receipt.ManifestDigest!==original.manifestDigest||receipt.DatabaseName!==ctx.database||!receipt.ApprovalRef||!receipt.BackupRef||!receipt.RestoreVerifiedRef)
   throw Error('Accounting receipt identity or file proof differs');
  return {ok:true,failures:[]};
 }catch(e){return {ok:false,failures:[e instanceof Error?e.message:String(e)]};}
}
export const casherAccountingAdditiveMigration:DrvoMigrationDefinition={
 migrationId:53,migrationKey:ACCOUNTING_MIGRATION_KEY,name:'Casher atomic accounting additive schema and readiness',
 dependencies:['cut-club-referral-tree'],checksum:sha256Hex(JSON.stringify(bundleFiles)),
 control:{kind:'schema',risk:'HIGH',requiresBackup:true,requiresManualApproval:true,lockProfile:'potentially-blocking',
 rollbackStrategy:'Atomic rollback before receipt; after receipt retain schema and pause capture while retaining readers and exclusion. Never roll back to unguarded writers.'},
 async apply(ctx){
  if(ctx.database!==PRODUCTION_DB||!ctx.appCommitSha||!ctx.accountingBundleApproval)throw Error('Accounting bundle requires explicit production migration-control approval');
  await applyAccountingBundle(ctx.pool,loadAccountingBundle(root,ctx.appCommitSha),'production',ctx.accountingBundleApproval);
 },
 verify:verifyRegisteredAccounting,
};
