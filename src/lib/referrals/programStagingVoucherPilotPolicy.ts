import 'server-only';
export type ReferralPilotScope={tenantId?:string;branchId?:number};
/** Temporary synthetic staging pilot. Default closed; no production mode. */
export function stagingVoucherPilotScopeEnabled(scope:ReferralPilotScope,e:Readonly<Record<string,string|undefined>>=process.env,now=Date.now()){
 const tenant=scope.tenantId,branch=scope.branchId;
 if(typeof tenant!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenant)||
 typeof branch!=='number'||!Number.isSafeInteger(branch)||branch<1||branch>2147483647)return false;
 const until=e.REFERRAL_STAGING_VOUCHER_PILOT_UNTIL;
 const expiry=until?Date.parse(until):NaN;
 if(!until||!Number.isFinite(expiry)||new Date(expiry).toISOString()!==until||expiry<=now||expiry-now>86400000)return false;
 return e.REFERRAL_STAGING_VOUCHER_PILOT==='1'&&e.REFERRAL_STAGING_VOUCHER_PILOT_SCOPE===tenant.toLowerCase()+':'+branch&&
 e.DB_SERVER==='127.0.0.1'&&e.DB_PORT==='14330'&&e.DB_DATABASE==='last132_agent'&&e.DB_USER==='drvo_agent'&&
 e.CLOUD_DB_SERVER==='127.0.0.1'&&e.CLOUD_DB_PORT==='14330'&&e.CLOUD_DB_NAME==='last132_agent'&&e.CLOUD_DB_USER==='drvo_agent'&&
 (!e.LOCAL_DB_SERVER||e.LOCAL_DB_SERVER==='127.0.0.1')&&
 (!e.LOCAL_DB_PORT||e.LOCAL_DB_PORT==='14330')&&(!e.LOCAL_DB_NAME||e.LOCAL_DB_NAME==='last132_agent')&&
 (!e.LOCAL_DB_USER||e.LOCAL_DB_USER==='drvo_agent')&&
 e.REFERRAL_PROGRAM_DRAFTS_ENABLED==='true'&&e.REFERRAL_PROGRAM_LIFECYCLE_ENABLED==='true'&&e.REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED==='true'&&
 e.POS_REFERRAL_CHECKOUT_ENABLED==='true'&&e.POS_REFERRAL_REDEEM_ENABLED==='true'&&e.POS_REFERRAL_REVERSAL_ENABLED==='true'&&e.POS_SALE_IDEMPOTENCY_ENABLED==='true';
}

/** Separate, default-off admission for credit awards only. No credit spending
 * or source-invoice refund permission is granted by this flag. */
export function stagingAwardUnitAllowed(unit:string,scope:ReferralPilotScope,e:Readonly<Record<string,string|undefined>>=process.env,now=Date.now()){
 return stagingVoucherPilotScopeEnabled(scope,e,now)&&
  (unit==='VOUCHER_BPS'||(unit==='CREDIT_MINOR'&&e.REFERRAL_STAGING_CREDIT_AWARD_PILOT==='1')||
    (unit==='COINS'&&e.REFERRAL_STAGING_COIN_AWARD_PILOT==='1'));
}

/** Credit spending/restoration requires separate explicit admission. */
export function stagingCreditSpendPilotEnabled(scope:ReferralPilotScope,e:Readonly<Record<string,string|undefined>>=process.env,now=Date.now()){
 return stagingAwardUnitAllowed('CREDIT_MINOR',scope,e,now)&&e.REFERRAL_STAGING_CREDIT_SPEND_PILOT==='1';
}
