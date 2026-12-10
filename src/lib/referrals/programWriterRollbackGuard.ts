import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {ReferralCheckoutError} from './referralCheckoutPolicy';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
const allowed=new WeakSet<Transaction>();
const disposableAwards=new WeakSet<Transaction>();
const disposableVoucherSpends=new WeakSet<Transaction>();
const disposableCreditSpends=new WeakSet<Transaction>();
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
export async function assertRollbackReferralWriterTransaction(tx:Transaction,allowDisposableVoucherAward=false,allowDisposableVoucherSpend=false,allowDisposableCreditSpend=false){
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
