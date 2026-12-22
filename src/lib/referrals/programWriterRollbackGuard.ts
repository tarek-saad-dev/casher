import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {ReferralCheckoutError} from './referralCheckoutPolicy';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {stagingCreditSpendPilotEnabled,dynamicLiveMode,type ReferralPilotScope} from './programStagingVoucherPilotPolicy';
const allowed=new WeakSet<Transaction>();
const disposableAwards=new WeakSet<Transaction>();
const disposableVoucherSpends=new WeakSet<Transaction>();
const disposableCreditSpends=new WeakSet<Transaction>();
const stagingVoucherPilot=new WeakMap<Transaction,{tenantId:string;branchId:number;operation:'award'|'spend'|'credit'}>();
const denied=()=>new ReferralCheckoutError('REFERRALS_DISABLED','العرض الديناميكي للمعاينة فقط',503);
async function checkIdentity(tx:Transaction){
 const e=process.env;
 if(e.DRVO_REFERRAL_ROLLBACK_TEST!=='1'||e.DRVO_DYNAMIC_REFERRAL_ROLLBACK_TEST!=='1'||
 e.DB_SERVER!=='127.0.0.1'||e.DB_PORT!=='14330'||e.DB_DATABASE!=='last132_agent'||e.DB_USER!=='drvo_agent'||
 e.CLOUD_DB_SERVER!=='127.0.0.1'||e.CLOUD_DB_PORT!=='14330'||e.CLOUD_DB_NAME!=='last132_agent'||e.CLOUD_DB_USER!=='drvo_agent'||
 e.POS_REFERRAL_CHECKOUT_ENABLED!=='true'||e.POS_REFERRAL_REVERSAL_ENABLED!=='true'||e.POS_SALE_IDEMPOTENCY_ENABLED!=='true')throw denied();
 const r=await new sql.Request(tx).query("SELECT DB_NAME() db,SUSER_SNAME() login,XACT_STATE() xs,@@TRANCOUNT tc;");
 const g=r.recordset[0];
 if(g?.db!=='last132_agent'||String(g?.login).toLowerCase()!=='drvo_agent'||Number(g?.xs)!==1||Number(g?.tc)!==1)throw denied();
}
/** Only the existing rollback runner explicitly enrolls its transaction. */
export async function enrollRollbackReferralWriterTransaction(tx:Transaction){await checkIdentity(tx);allowed.add(tx);}
/** Deliberately limited to disposable CI; never authorizes shared staging or production. */
export function disposableDynamicCheckoutEnabled(){
 const e=process.env;
 return e.CI==='true'&&e.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT==='1'&&
 e.REFERRAL_EPHEMERAL_SQL==='1'&&e.DECEMBER_EPHEMERAL_SQL==='1'&&e.CUT_CLUB_EPHEMERAL_SQL==='1'&&
 e.CUT_CLUB_EPHEMERAL_HOST==='127.0.0.1'&&!e.DB_SERVER&&!e.CLOUD_DB_SERVER&&
 (!e.LOCAL_DB_SERVER||e.LOCAL_DB_SERVER==='127.0.0.1')&&
 e.POS_REFERRAL_CHECKOUT_ENABLED==='true'&&e.POS_REFERRAL_REVERSAL_ENABLED==='true'&&e.POS_SALE_IDEMPOTENCY_ENABLED==='true';
}
export async function assertDisposableDynamicCheckoutTransaction(tx:Transaction){
 if(!disposableDynamicCheckoutEnabled())throw denied();
 await assertDisposableReferralTransaction(tx);
}
export async function enrollDisposableDynamicAwardTransaction(tx:Transaction){
 await assertDisposableDynamicCheckoutTransaction(tx);
 disposableAwards.add(tx);
}
export function isDisposableDynamicAwardTransaction(tx:Transaction){return disposableAwards.has(tx);}
/** Spend enrollment is deliberately distinct from award and credit admission. */
export async function enrollDisposableDynamicVoucherTransaction(tx:Transaction){
 await assertDisposableDynamicCheckoutTransaction(tx);
 if(process.env.POS_REFERRAL_REDEEM_ENABLED!=='true')throw denied();
 disposableVoucherSpends.add(tx);
}
export function disposableDynamicCreditEnabled(){
 return disposableDynamicCheckoutEnabled()&&process.env.REFERRAL_DISPOSABLE_DYNAMIC_CREDIT==='1';
}
export function disposableDynamicCoinsEnabled(){
 return disposableDynamicCheckoutEnabled()&&process.env.REFERRAL_DISPOSABLE_DYNAMIC_COINS==='1';
}
export function disposableAwardUnitAllowed(unit:string){
 return unit==='VOUCHER_BPS'||(unit==='CREDIT_MINOR'&&disposableDynamicCreditEnabled())||
  (unit==='COINS'&&disposableDynamicCoinsEnabled());
}
export async function enrollDisposableDynamicCreditTransaction(tx:Transaction){
 if(!disposableDynamicCreditEnabled())throw denied();
 await assertDisposableDynamicCheckoutTransaction(tx);
 disposableCreditSpends.add(tx);
}
/** Verify the database identity and tenant/branch ownership in the same
 * transaction, not only a caller-controlled environment flag.
 * Staging: the staging SQL identity and the exclusive synthetic tenant branch.
 * Production: the configured production database and an active tenant that
 * alone owns the allow-listed branch. */
async function assertStagingVoucherPilot(tx:Transaction,scope:ReferralPilotScope){
 const mode=dynamicLiveMode(scope);
 if(!mode)throw denied();
 const identity=await new sql.Request(tx).query("SELECT DB_NAME() db,SUSER_SNAME() login,XACT_STATE() xs,@@TRANCOUNT tc;");
 const g=identity.recordset[0];
 if(identity.recordset.length!==1||Number(g?.xs)!==1||Number(g?.tc)!==1)throw denied();
 if(mode==='staging'){
  if(g?.db!=='last132_agent'||String(g?.login).toLowerCase()!=='drvo_agent')throw denied();
 }else if(String(g?.db)!==process.env.REFERRAL_DYNAMIC_PRODUCTION_DB||g?.db==='last132_agent')throw denied();
 const own=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId).query(`
 SELECT t.Code,t.Name FROM dbo.Tenant t WITH(HOLDLOCK)
 JOIN dbo.Location l WITH(HOLDLOCK) ON l.TenantId=t.TenantId AND l.LegacyBranchId=@branch
 WHERE t.TenantId=@tenant AND t.Status=N'active' AND l.Status=N'active'
 AND NOT EXISTS(SELECT 1 FROM dbo.Location x WITH(HOLDLOCK) WHERE x.LegacyBranchId=@branch AND x.TenantId<>@tenant);`);
 const row=own.recordset[0];
 if(own.recordset.length!==1)throw denied();
 if(mode==='staging'&&(!/^DRVO_[A-F0-9]{10}$/.test(String(row?.Code))||!/^CUT248-HTTP-[A-F0-9]{12}$/.test(String(row?.Name))))throw denied();
 // A synthetic staging tenant must never be admitted as a production scope.
 if(mode==='production'&&/^CUT248-HTTP-/.test(String(row?.Name)))throw denied();
}
export async function enrollStagingVoucherPilotTransaction(tx:Transaction,scope:ReferralPilotScope,operation:'award'|'spend'|'credit'){
 if(stagingVoucherPilot.has(tx)||!['award','spend','credit'].includes(operation)||
    (operation==='credit'&&!stagingCreditSpendPilotEnabled(scope)))throw denied();
 await assertStagingVoucherPilot(tx,scope);
 stagingVoucherPilot.set(tx,{tenantId:scope.tenantId!.toLowerCase(),branchId:scope.branchId!,operation});
}
export function isStagingVoucherPilotTransaction(tx:Transaction){return stagingVoucherPilot.has(tx);}
export async function assertRollbackReferralWriterTransaction(tx:Transaction,allowDisposableVoucherAward=false,allowDisposableVoucherSpend=false,allowDisposableCreditSpend=false,scope?:ReferralPilotScope){
 const pilot=stagingVoucherPilot.get(tx);
 if(pilot){
  if(!scope||scope.tenantId?.toLowerCase()!==pilot.tenantId||scope.branchId!==pilot.branchId||
    (pilot.operation==='credit'?(!allowDisposableCreditSpend||allowDisposableVoucherAward||allowDisposableVoucherSpend||!stagingCreditSpendPilotEnabled(scope)):
      allowDisposableCreditSpend||(pilot.operation==='award'?(!allowDisposableVoucherAward||allowDisposableVoucherSpend):(!allowDisposableVoucherSpend||allowDisposableVoucherAward))))throw denied();
  await assertStagingVoucherPilot(tx,scope);return;
 }
 if(allowDisposableCreditSpend&&disposableCreditSpends.has(tx)){
  if(!disposableDynamicCreditEnabled())throw denied();
  await assertDisposableDynamicCheckoutTransaction(tx);return;
 }
 if(allowDisposableVoucherSpend&&disposableVoucherSpends.has(tx)){
  await assertDisposableDynamicCheckoutTransaction(tx);
  if(process.env.POS_REFERRAL_REDEEM_ENABLED!=='true')throw denied();
  return;
 }
 if(allowDisposableVoucherAward&&disposableAwards.has(tx)){
  await assertDisposableDynamicCheckoutTransaction(tx);return;
 }
 if(!allowed.has(tx))throw denied();
 await checkIdentity(tx);
}
