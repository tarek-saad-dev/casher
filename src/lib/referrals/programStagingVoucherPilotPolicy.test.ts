import {describe,it,expect,vi,beforeEach} from 'vitest';
vi.mock('server-only',()=>({}));
const m=vi.hoisted(()=>({query:vi.fn()}));
vi.mock('@/lib/db',()=>({sql:{UniqueIdentifier:'uuid',Int:'int',Request:class{input(){return this;}query(q:string){return m.query(q);}}}}));
import {stagingVoucherPilotScopeEnabled,stagingAwardUnitAllowed,stagingCreditSpendPilotEnabled} from './programStagingVoucherPilotPolicy';
import {enrollStagingVoucherPilotTransaction,assertRollbackReferralWriterTransaction} from './programWriterRollbackGuard';
const scope={tenantId:'11111111-1111-4111-8111-111111111111',branchId:7};
const env=()=>({REFERRAL_STAGING_VOUCHER_PILOT:'1',REFERRAL_STAGING_VOUCHER_PILOT_SCOPE:scope.tenantId+':7',
 REFERRAL_STAGING_VOUCHER_PILOT_UNTIL:new Date(Date.now()+3600000).toISOString(),
 DB_SERVER:'127.0.0.1',DB_PORT:'14330',DB_DATABASE:'last132_agent',DB_USER:'drvo_agent',
 CLOUD_DB_SERVER:'127.0.0.1',CLOUD_DB_PORT:'14330',CLOUD_DB_NAME:'last132_agent',CLOUD_DB_USER:'drvo_agent',
 REFERRAL_PROGRAM_DRAFTS_ENABLED:'true',REFERRAL_PROGRAM_LIFECYCLE_ENABLED:'true',REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED:'true',
 POS_REFERRAL_CHECKOUT_ENABLED:'true',POS_REFERRAL_REDEEM_ENABLED:'true',POS_REFERRAL_REVERSAL_ENABLED:'true',POS_SALE_IDEMPOTENCY_ENABLED:'true'});
const identity={recordset:[{db:'last132_agent',login:'drvo_agent',xs:1,tc:1}]};
const tenant={recordset:[{Code:'DRVO_0123456789',Name:'CUT248-HTTP-0123456789AB'}]};
const tx=()=>({} as import('mssql').Transaction);
describe('scoped staging voucher pilot',()=>{
 beforeEach(()=>m.query.mockReset());
 it('defaults closed, requires exact branch and tenant and an expiry within one day',()=>{
  const e=env();
  expect(stagingVoucherPilotScopeEnabled(scope,{})).toBe(false);
  expect(stagingVoucherPilotScopeEnabled(scope,e)).toBe(true);
  expect(stagingVoucherPilotScopeEnabled({...scope,branchId:8},e)).toBe(false);
  expect(stagingVoucherPilotScopeEnabled({...scope,tenantId:'22222222-2222-4222-8222-222222222222'},e)).toBe(false);
  for(const k of Object.keys(e))expect(stagingVoucherPilotScopeEnabled(scope,{...e,[k]:''}),k).toBe(false);
  expect(stagingVoucherPilotScopeEnabled(scope,{...e,DB_DATABASE:'last132'})).toBe(false);
  expect(stagingVoucherPilotScopeEnabled(scope,{...e,CLOUD_DB_NAME:'last132'})).toBe(false);
  expect(stagingVoucherPilotScopeEnabled(scope,{...e,LOCAL_DB_SERVER:'remote'})).toBe(false);
  for(const override of [{LOCAL_DB_PORT:'1433'},{LOCAL_DB_NAME:'other'},{LOCAL_DB_USER:'other'}])
   expect(stagingVoucherPilotScopeEnabled(scope,{...e,...override})).toBe(false);
  expect(stagingVoucherPilotScopeEnabled(scope,{...e,REFERRAL_STAGING_VOUCHER_PILOT_UNTIL:new Date(Date.now()-1000).toISOString()})).toBe(false);
  expect(stagingVoucherPilotScopeEnabled(scope,{...e,REFERRAL_STAGING_VOUCHER_PILOT_UNTIL:new Date(Date.now()+90000000).toISOString()})).toBe(false);
 });
 it('admits credit awards only with an explicit scoped flag, never coins or production',()=>{
  const e=env();
  expect(stagingAwardUnitAllowed('VOUCHER_BPS',scope,e)).toBe(true);
  expect(stagingAwardUnitAllowed('CREDIT_MINOR',scope,e)).toBe(false);
  const credit={...e,REFERRAL_STAGING_CREDIT_AWARD_PILOT:'1'};
  expect(stagingAwardUnitAllowed('CREDIT_MINOR',scope,credit)).toBe(true);
  expect(stagingAwardUnitAllowed('COINS',scope,credit)).toBe(false);
  const coins={...e,REFERRAL_STAGING_COIN_AWARD_PILOT:'1'};
  expect(stagingAwardUnitAllowed('COINS',scope,coins)).toBe(true);
  expect(stagingAwardUnitAllowed('COINS',{...scope,branchId:8},coins)).toBe(false);
  expect(stagingAwardUnitAllowed('COINS',scope,{...coins,DB_DATABASE:'last132'})).toBe(false);
  expect(stagingCreditSpendPilotEnabled(scope,coins)).toBe(false);
  expect(stagingAwardUnitAllowed('CREDIT_MINOR',{...scope,branchId:8},credit)).toBe(false);
  expect(stagingAwardUnitAllowed('CREDIT_MINOR',scope,{...credit,DB_DATABASE:'last132'})).toBe(false);
  expect(stagingAwardUnitAllowed('CREDIT_MINOR',scope,{...credit,REFERRAL_STAGING_VOUCHER_PILOT:'0'})).toBe(false);
 });
 it('requires both credit flags and exact branch for spend/restoration',async()=>{
  const award={...env(),REFERRAL_STAGING_CREDIT_AWARD_PILOT:'1'};
  expect(stagingCreditSpendPilotEnabled(scope,award)).toBe(false);
  const spend={...award,REFERRAL_STAGING_CREDIT_SPEND_PILOT:'1'};
  expect(stagingCreditSpendPilotEnabled(scope,spend)).toBe(true);
  expect(stagingCreditSpendPilotEnabled(scope,{...spend,REFERRAL_STAGING_CREDIT_AWARD_PILOT:'0'})).toBe(false);
  expect(stagingCreditSpendPilotEnabled({...scope,branchId:8},spend)).toBe(false);
  for(const [k,v] of Object.entries(spend))vi.stubEnv(k,v);
  for(const key of ['LOCAL_DB_SERVER','LOCAL_DB_PORT','LOCAL_DB_NAME','LOCAL_DB_USER'])vi.stubEnv(key,'');
  const t=tx();
  try{
   m.query.mockResolvedValueOnce(identity).mockResolvedValueOnce(tenant).mockResolvedValueOnce(identity).mockResolvedValueOnce(tenant);
   await enrollStagingVoucherPilotTransaction(t,scope,'credit');
   await expect(assertRollbackReferralWriterTransaction(t,false,false,true,scope)).resolves.toBeUndefined();
   await expect(assertRollbackReferralWriterTransaction(t,true,false,false,scope)).rejects.toMatchObject({status:503});
   await expect(assertRollbackReferralWriterTransaction(t,false,true,false,scope)).rejects.toMatchObject({status:503});
   await expect(assertRollbackReferralWriterTransaction(t,false,false,true,{...scope,branchId:8})).rejects.toMatchObject({status:503});
   await expect(assertRollbackReferralWriterTransaction(t,false,false,true)).rejects.toMatchObject({status:503});
   vi.stubEnv('REFERRAL_STAGING_CREDIT_SPEND_PILOT','0');
   await expect(assertRollbackReferralWriterTransaction(t,false,false,true,scope)).rejects.toMatchObject({status:503});
  }finally{vi.unstubAllEnvs();}
 });
 it('requires exact SQL identity and synthetic tenant, not CUT customers',async()=>{
  for(const [k,v] of Object.entries(env()))vi.stubEnv(k,v);
  for(const key of ['LOCAL_DB_SERVER','LOCAL_DB_PORT','LOCAL_DB_NAME','LOCAL_DB_USER'])vi.stubEnv(key,'');
  try{
   for(const bad of [{recordset:[{...identity.recordset[0],db:'last132'}]},{recordset:[{...identity.recordset[0],login:'sa'}]},{recordset:[{...identity.recordset[0],tc:2}]}]){
    m.query.mockResolvedValueOnce(bad);
    await expect(enrollStagingVoucherPilotTransaction(tx(),scope,'award')).rejects.toMatchObject({status:503});
   }
   m.query.mockResolvedValueOnce(identity).mockResolvedValueOnce({recordset:[{Code:'CASHER_BOOT',Name:'CUT Salon'}]});
   await expect(enrollStagingVoucherPilotTransaction(tx(),scope,'award')).rejects.toMatchObject({status:503});
  }finally{vi.unstubAllEnvs();}
 });
 it.each(['award','spend'] as const)('enrolls %s only on the same transaction and scope, rechecking the flag',async(operation)=>{
  for(const [k,v] of Object.entries(env()))vi.stubEnv(k,v);
  for(const key of ['LOCAL_DB_SERVER','LOCAL_DB_PORT','LOCAL_DB_NAME','LOCAL_DB_USER'])vi.stubEnv(key,'');
  const t=tx(),award=operation==='award';
  try{
   m.query.mockResolvedValueOnce(identity).mockResolvedValueOnce(tenant)
    .mockResolvedValueOnce(identity).mockResolvedValueOnce(tenant);
   await enrollStagingVoucherPilotTransaction(t,scope,operation);
   await expect(assertRollbackReferralWriterTransaction(t,award,!award,false,scope)).resolves.toBeUndefined();
   await expect(assertRollbackReferralWriterTransaction(t,!award,award,false,scope)).rejects.toMatchObject({status:503});
   await expect(assertRollbackReferralWriterTransaction(t,false,false,true,scope)).rejects.toMatchObject({status:503});
   await expect(assertRollbackReferralWriterTransaction(t,award,!award,false,{...scope,branchId:8})).rejects.toMatchObject({status:503});
   await expect(assertRollbackReferralWriterTransaction(tx(),award,!award,false,scope)).rejects.toMatchObject({status:503});
   expect(m.query).toHaveBeenCalledTimes(4);
   vi.stubEnv('REFERRAL_STAGING_VOUCHER_PILOT','0');
   await expect(assertRollbackReferralWriterTransaction(t,award,!award,false,scope)).rejects.toMatchObject({status:503});
  }finally{vi.unstubAllEnvs();}
 });
});

describe('production dynamic referral scope',()=>{
 const prod=()=>({REFERRAL_DYNAMIC_PRODUCTION:'1',REFERRAL_DYNAMIC_PRODUCTION_DB:'last132',
  REFERRAL_DYNAMIC_PRODUCTION_SCOPES:'99999999-9999-4999-8999-999999999999:3, '+scope.tenantId.toUpperCase()+':7',
  DB_DATABASE:'last132',
  REFERRAL_PROGRAM_DRAFTS_ENABLED:'true',REFERRAL_PROGRAM_LIFECYCLE_ENABLED:'true',REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED:'true',
  POS_REFERRAL_CHECKOUT_ENABLED:'true',POS_REFERRAL_REDEEM_ENABLED:'true',POS_REFERRAL_REVERSAL_ENABLED:'true',POS_SALE_IDEMPOTENCY_ENABLED:'true'});
 const prodIdentity={recordset:[{db:'last132',login:'casher_app',xs:1,tc:1}]};
 const realTenant={recordset:[{Code:'CUT',Name:'CUT Salon'}]};
 beforeEach(()=>m.query.mockReset());
 it('defaults closed and needs the switch, database name, exact allow-listed scope and every writer flag',async()=>{
  const {productionDynamicScopeEnabled,dynamicLiveMode}=await import('./programStagingVoucherPilotPolicy');
  const e=prod();
  expect(productionDynamicScopeEnabled(scope,{})).toBe(false);
  expect(productionDynamicScopeEnabled(scope,e)).toBe(true);
  expect(dynamicLiveMode(scope,e)).toBe('production');
  expect(productionDynamicScopeEnabled({...scope,branchId:8},e)).toBe(false);
  for(const k of Object.keys(e).filter(k=>k!=='DB_DATABASE'))expect(productionDynamicScopeEnabled(scope,{...e,[k]:''}),k).toBe(false);
  expect(productionDynamicScopeEnabled(scope,{...e,REFERRAL_DYNAMIC_PRODUCTION_DB:'last132_agent'})).toBe(false);
  expect(productionDynamicScopeEnabled(scope,{...e,REFERRAL_DYNAMIC_PRODUCTION_DB:"x';--"})).toBe(false);
  expect(productionDynamicScopeEnabled(scope,{...e,REFERRAL_STAGING_VOUCHER_PILOT:'1'})).toBe(false);
 });
 it('admits vouchers with the scope, and credit award, credit spend and coins each only with their own flag',()=>{
  const e=prod();
  expect(stagingAwardUnitAllowed('VOUCHER_BPS',scope,e)).toBe(true);
  expect(stagingAwardUnitAllowed('CREDIT_MINOR',scope,e)).toBe(false);
  expect(stagingAwardUnitAllowed('COINS',scope,e)).toBe(false);
  expect(stagingAwardUnitAllowed('CREDIT_MINOR',scope,{...e,REFERRAL_STAGING_CREDIT_AWARD_PILOT:'1'})).toBe(false);
  const credit={...e,REFERRAL_DYNAMIC_PRODUCTION_CREDIT_AWARD:'1'};
  expect(stagingAwardUnitAllowed('CREDIT_MINOR',scope,credit)).toBe(true);
  expect(stagingCreditSpendPilotEnabled(scope,credit)).toBe(false);
  expect(stagingCreditSpendPilotEnabled(scope,{...credit,REFERRAL_DYNAMIC_PRODUCTION_CREDIT_SPEND:'1'})).toBe(true);
  expect(stagingCreditSpendPilotEnabled(scope,{...e,REFERRAL_DYNAMIC_PRODUCTION_CREDIT_SPEND:'1'})).toBe(false);
  expect(stagingAwardUnitAllowed('COINS',scope,{...e,REFERRAL_DYNAMIC_PRODUCTION_COIN_AWARD:'1'})).toBe(true);
  expect(stagingAwardUnitAllowed('COINS',{...scope,branchId:8},{...e,REFERRAL_DYNAMIC_PRODUCTION_COIN_AWARD:'1'})).toBe(false);
 });
 it('re-checks the production database and a real, solely owned tenant branch inside the transaction',async()=>{
  for(const [k,v] of Object.entries(prod()))vi.stubEnv(k,v);
  vi.stubEnv('REFERRAL_STAGING_VOUCHER_PILOT','');
  try{
   m.query.mockResolvedValueOnce(prodIdentity).mockResolvedValueOnce(realTenant);
   const t=tx();
   await enrollStagingVoucherPilotTransaction(t,scope,'award');
   m.query.mockResolvedValueOnce(prodIdentity).mockResolvedValueOnce(realTenant);
   await expect(assertRollbackReferralWriterTransaction(t,true,false,false,scope)).resolves.toBeUndefined();
   for(const bad of [{recordset:[{...prodIdentity.recordset[0],db:'last132_agent'}]},{recordset:[{...prodIdentity.recordset[0],db:'other'}]},{recordset:[{...prodIdentity.recordset[0],tc:2}]}]){
    m.query.mockResolvedValueOnce(bad);
    await expect(enrollStagingVoucherPilotTransaction(tx(),scope,'award')).rejects.toMatchObject({status:503});
   }
   m.query.mockResolvedValueOnce(prodIdentity).mockResolvedValueOnce({recordset:[]});
   await expect(enrollStagingVoucherPilotTransaction(tx(),scope,'award')).rejects.toMatchObject({status:503});
   m.query.mockResolvedValueOnce(prodIdentity).mockResolvedValueOnce(tenant);
   await expect(enrollStagingVoucherPilotTransaction(tx(),scope,'award')).rejects.toMatchObject({status:503});
  }finally{vi.unstubAllEnvs();}
 });
});
