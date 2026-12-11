import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {ReferralCheckoutError} from './referralCheckoutPolicy';
const allowed=new WeakSet<Transaction>();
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
export async function assertRollbackReferralWriterTransaction(tx:Transaction){
 if(!allowed.has(tx))throw denied();
 await checkIdentity(tx);
}
