import 'server-only';
export type ReferralPilotScope={tenantId?:string;branchId?:number};
type Env=Readonly<Record<string,string|undefined>>;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validScope(scope:ReferralPilotScope){
 const tenant=scope.tenantId,branch=scope.branchId;
 return typeof tenant==='string'&&UUID.test(tenant)&&typeof branch==='number'&&Number.isSafeInteger(branch)&&branch>=1&&branch<=2147483647;
}
const writerFlags=(e:Env)=>e.REFERRAL_PROGRAM_DRAFTS_ENABLED==='true'&&e.REFERRAL_PROGRAM_LIFECYCLE_ENABLED==='true'&&e.REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED==='true'&&
 e.POS_REFERRAL_CHECKOUT_ENABLED==='true'&&e.POS_REFERRAL_REDEEM_ENABLED==='true'&&e.POS_REFERRAL_REVERSAL_ENABLED==='true'&&e.POS_SALE_IDEMPOTENCY_ENABLED==='true';

/** Temporary synthetic staging pilot. Default closed; staging database identity only. */
function stagingScopeEnabled(scope:ReferralPilotScope,e:Env,now:number){
 if(!validScope(scope))return false;
 const tenant=scope.tenantId!,branch=scope.branchId!;
 const until=e.REFERRAL_STAGING_VOUCHER_PILOT_UNTIL;
 const expiry=until?Date.parse(until):NaN;
 if(!until||!Number.isFinite(expiry)||new Date(expiry).toISOString()!==until||expiry<=now||expiry-now>86400000)return false;
 return e.REFERRAL_STAGING_VOUCHER_PILOT==='1'&&e.REFERRAL_STAGING_VOUCHER_PILOT_SCOPE===tenant.toLowerCase()+':'+branch&&
 e.DB_SERVER==='127.0.0.1'&&e.DB_PORT==='14330'&&e.DB_DATABASE==='last132_agent'&&e.DB_USER==='drvo_agent'&&
 e.CLOUD_DB_SERVER==='127.0.0.1'&&e.CLOUD_DB_PORT==='14330'&&e.CLOUD_DB_NAME==='last132_agent'&&e.CLOUD_DB_USER==='drvo_agent'&&
 (!e.LOCAL_DB_SERVER||e.LOCAL_DB_SERVER==='127.0.0.1')&&
 (!e.LOCAL_DB_PORT||e.LOCAL_DB_PORT==='14330')&&(!e.LOCAL_DB_NAME||e.LOCAL_DB_NAME==='last132_agent')&&
 (!e.LOCAL_DB_USER||e.LOCAL_DB_USER==='drvo_agent')&&writerFlags(e);
}

/** Production admission for dynamic referral programs. Default closed. Needs the
 * explicit production switch, the expected production database name, an exact
 * tenant:branch allow-list entry and every writer flag. The writer guard re-checks
 * the database identity and tenant/branch ownership inside the sale transaction. */
export function productionDynamicScopeEnabled(scope:ReferralPilotScope,e:Env=process.env){
 if(!validScope(scope)||e.REFERRAL_DYNAMIC_PRODUCTION!=='1')return false;
 const db=e.REFERRAL_DYNAMIC_PRODUCTION_DB;
 if(!db||!/^[A-Za-z0-9_]{1,128}$/.test(db)||db==='last132_agent')return false;
 // The staging pilot and production mode never run together.
 if(e.REFERRAL_STAGING_VOUCHER_PILOT==='1')return false;
 const allowed=(e.REFERRAL_DYNAMIC_PRODUCTION_SCOPES??'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
 if(!allowed.includes(scope.tenantId!.toLowerCase()+':'+scope.branchId))return false;
 return writerFlags(e);
}

export function dynamicLiveMode(scope:ReferralPilotScope,e:Env=process.env,now=Date.now()):'staging'|'production'|null{
 if(productionDynamicScopeEnabled(scope,e))return 'production';
 if(stagingScopeEnabled(scope,e,now))return 'staging';
 return null;
}

/** Live dynamic admission: the synthetic staging pilot or the production scope. */
export function stagingVoucherPilotScopeEnabled(scope:ReferralPilotScope,e:Env=process.env,now=Date.now()){
 return dynamicLiveMode(scope,e,now)!==null;
}

/** Separate, default-off admission per reward unit. Vouchers come with the scope;
 * credit and coins each need their own flag for the active mode. */
export function stagingAwardUnitAllowed(unit:string,scope:ReferralPilotScope,e:Env=process.env,now=Date.now()){
 const mode=dynamicLiveMode(scope,e,now);
 if(!mode)return false;
 if(unit==='VOUCHER_BPS')return true;
 if(unit==='CREDIT_MINOR')return mode==='production'?e.REFERRAL_DYNAMIC_PRODUCTION_CREDIT_AWARD==='1':e.REFERRAL_STAGING_CREDIT_AWARD_PILOT==='1';
 if(unit==='COINS')return mode==='production'?e.REFERRAL_DYNAMIC_PRODUCTION_COIN_AWARD==='1':e.REFERRAL_STAGING_COIN_AWARD_PILOT==='1';
 return false;
}

/** Credit spending/restoration requires separate explicit admission. */
export function stagingCreditSpendPilotEnabled(scope:ReferralPilotScope,e:Env=process.env,now=Date.now()){
 const mode=dynamicLiveMode(scope,e,now);
 return stagingAwardUnitAllowed('CREDIT_MINOR',scope,e,now)&&
  (mode==='production'?e.REFERRAL_DYNAMIC_PRODUCTION_CREDIT_SPEND==='1':e.REFERRAL_STAGING_CREDIT_SPEND_PILOT==='1');
}
