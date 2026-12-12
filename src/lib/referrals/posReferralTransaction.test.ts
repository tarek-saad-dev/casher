import fs from 'node:fs';
import {describe,it,expect,vi,beforeEach} from 'vitest';
const mock=vi.hoisted(()=>({prepare:vi.fn(),finalize:vi.fn(),query:vi.fn(),guard:vi.fn(),voucherPrepare:vi.fn(),voucherFinalize:vi.fn(),creditPrepare:vi.fn(),creditFinalize:vi.fn(),dynamicEnabled:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('./programWriterRollbackGuard',()=>({assertRollbackReferralWriterTransaction:mock.guard,disposableDynamicCheckoutEnabled:mock.dynamicEnabled}));
vi.mock('./programWriterRollbackTransaction',()=>({prepareRollbackWriterReferral:vi.fn(),finalizeRollbackWriterReferral:vi.fn()}));
vi.mock('./programCreditFixtureLedger',()=>({prepareRollbackReferralCredit:mock.creditPrepare,finalizeRollbackReferralCredit:mock.creditFinalize}));
vi.mock('./programVoucherFixtureRedemption',()=>({prepareRollbackProgramVoucher:mock.voucherPrepare,finalizeRollbackProgramVoucher:mock.voucherFinalize}));
vi.mock('./referralSaleTransaction.service',()=>({prepareReferralSaleTransaction:mock.prepare,finalizeReferralSaleTransaction:mock.finalize}));
vi.mock('@/lib/db',()=>({sql:{UniqueIdentifier:'uuid',Int:'int',Request:class{
  input(){return this;} query(q:string){return mock.query(q);}
}}}));
import {preparePosReferral,finalizePosReferral} from './posReferralTransaction';
import {priceReferralCredit} from './programCreditPricing';
import {priceFirstVisitReferral,priceReferralAtBasisPoints} from './referralCheckoutPolicy';
const tx={} as import('mssql').Transaction;
const line={proId:9,sPrice:200,qty:1,bonus:0,dis:0,disVal:0};
const input={clientId:7,tenantId:'tenant',referralCode:'CUT-0123456789ABCDEF01234567',items:[line],
  computed:priceFirstVisitReferral([line],{}),activeAllocations:[{paymentMethodId:1,amount:100}],headerPaymentMethodId:1,isSplitPayment:false};
describe('shared POS referral transaction',()=>{
  beforeEach(()=>{vi.resetAllMocks();mock.guard.mockRejectedValue(Object.assign(Error('disabled'),{code:'REFERRALS_DISABLED',status:503}));mock.prepare.mockResolvedValue({tenantId:'tenant',clientId:7,reservation:{claimId:1}});mock.query.mockResolvedValue({recordset:[{PaymentID:1}]});});
  it('requires a fresh campaign quote rather than falling back to the fixed first-visit discount',async()=>{
    mock.dynamicEnabled.mockReturnValue(true);
    await expect(preparePosReferral(tx,input)).rejects.toMatchObject({code:'DYNAMIC_QUOTE_REQUIRED',status:409});
    expect(mock.prepare).not.toHaveBeenCalled();expect(mock.query).not.toHaveBeenCalled();
  });
  it('fails closed for an old first-visit request in runtime preview mode even without disposable checkout',async()=>{
    vi.stubEnv('REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED','true');
    try{
      await expect(preparePosReferral(tx,input)).rejects.toMatchObject({code:'DYNAMIC_QUOTE_REQUIRED',status:409});
      expect(mock.prepare).not.toHaveBeenCalled();expect(mock.query).not.toHaveBeenCalled();
    }finally{vi.unstubAllEnvs();}
  });
  it.each([null,{}, {programId:'forged'}])('rejects a dynamic quote before legacy financial preparation',async(dynamicReferralQuote)=>{
    await expect(preparePosReferral(tx,{...input,dynamicReferralQuote})).rejects.toMatchObject({code:'REFERRALS_DISABLED',status:503});
    expect(mock.prepare).not.toHaveBeenCalled();expect(mock.query).not.toHaveBeenCalled();
  });
  it('uses a reserved variable voucher and the same writer transaction, never the legacy 20% path',async()=>{
    mock.guard.mockResolvedValue(undefined);
    mock.prepare.mockResolvedValue({tenantId:'tenant',clientId:7,reservation:null});
    const pricing=priceReferralAtBasisPoints([line],{},2500);
    const reservation={tenantId:'tenant',clientId:7,branchId:1,voucherId:12,discountBps:2500,grandTotalMinor:15000,lines:[line]};
    mock.voucherPrepare.mockResolvedValue({reservation,pricing});
    const quote={kind:'VOUCHER_REDEMPTION',discountBps:2500};
    const v={...input,referralCode:null,branchId:1,referralVoucherId:12,dynamicReferralQuote:quote,computed:pricing,activeAllocations:[{paymentMethodId:1,amount:150}]};
    const prep=await preparePosReferral(tx,v);
    expect(mock.voucherPrepare).toHaveBeenCalledWith(tx,expect.objectContaining({tenantId:'tenant',clientId:7,voucherId:12,branchId:1}),quote);
    expect(mock.prepare).toHaveBeenCalledWith(tx,{tenantId:'tenant',clientId:7,items:[line]});
    const invoice={invID:99,invType:'مبيعات',expectedGrandTotal:150};
    await finalizePosReferral(tx,prep,invoice);
    expect(mock.voucherFinalize).toHaveBeenCalledWith(tx,reservation,invoice);
    expect(mock.finalize).toHaveBeenCalledWith(tx,{tenantId:'tenant',clientId:7,reservation:null},invoice);
    await expect(preparePosReferral(tx,{...v,computed:input.computed})).rejects.toMatchObject({code:'REFERRAL_DISCOUNT_CONFLICT'});
  });
  it('treats credit as discount and finalizes only against exact collected cash',async()=>{
    mock.guard.mockResolvedValue(undefined);
    mock.prepare.mockResolvedValue({tenantId:'tenant',clientId:7,reservation:null});
    const pricing=priceReferralCredit([line],{},3000);
    const reservation={tenantId:'tenant',clientId:7,branchId:1,amountMinor:3000,grandTotalMinor:17000,lines:[line]};
    mock.creditPrepare.mockResolvedValue({reservation,pricing});
    const quote={kind:'CREDIT_REDEMPTION',amountMinor:3000};
    const v={...input,referralCode:null,branchId:1,dynamicReferralQuote:quote,computed:pricing,activeAllocations:[{paymentMethodId:1,amount:170}]};
    const prep=await preparePosReferral(tx,v);
    expect(mock.creditPrepare).toHaveBeenCalledWith(tx,expect.objectContaining({tenantId:'tenant',clientId:7,branchId:1}),quote);
    const invoice={invID:98,invType:'مبيعات',expectedGrandTotal:170};
    await finalizePosReferral(tx,prep,invoice);
    expect(mock.creditFinalize).toHaveBeenCalledWith(tx,reservation,invoice);
    expect(mock.finalize).toHaveBeenCalledWith(tx,{tenantId:'tenant',clientId:7,reservation:null},invoice);
    await expect(preparePosReferral(tx,{...v,activeAllocations:[{paymentMethodId:1,amount:200}]})).rejects.toMatchObject({code:'REFERRAL_DISCOUNT_CONFLICT'});
    await expect(preparePosReferral(tx,{...v,decemberClaim:{}})).rejects.toMatchObject({code:'REFERRAL_DISCOUNT_CONFLICT'});
  });
  it('rejects December stacking before touching the ledger',async()=>{
    await expect(preparePosReferral(tx,{...input,decemberClaim:{}})).rejects.toMatchObject({code:'REFERRAL_DISCOUNT_CONFLICT'});
    expect(mock.prepare).not.toHaveBeenCalled();
  });
  it('rejects forged totals and non-tenant payments',async()=>{
    await expect(preparePosReferral(tx,{...input,computed:{...input.computed,grandTotal:1}})).rejects.toMatchObject({code:'REFERRAL_DISCOUNT_CONFLICT'});
    mock.query.mockResolvedValue({recordset:[]});
    await expect(preparePosReferral(tx,input)).rejects.toMatchObject({code:'REFERRAL_NOT_ELIGIBLE'});
  });
  it('refuses foreign clearing even if both actual payment methods belong to tenant',async()=>{
    const split={...input,isSplitPayment:true,headerPaymentMethodId:3,activeAllocations:[{paymentMethodId:1,amount:50},{paymentMethodId:2,amount:50}]};
    mock.query.mockResolvedValue({recordset:[{PaymentID:1},{PaymentID:2}]});
    await expect(preparePosReferral(tx,split)).rejects.toMatchObject({code:'REFERRAL_SPLIT_CONFIG_UNAVAILABLE',status:409});
    mock.query.mockResolvedValue({recordset:[{PaymentID:1},{PaymentID:2},{PaymentID:3}]});
    await expect(preparePosReferral(tx,split)).resolves.toBeTruthy();
    mock.query.mockResolvedValue({recordset:[{PaymentID:1},{PaymentID:3}]});
    await expect(preparePosReferral(tx,split)).rejects.toMatchObject({code:'REFERRAL_NOT_ELIGIBLE',status:404});
  });
  it('keeps the same transaction for preparation and finalization',async()=>{
    const prep=await preparePosReferral(tx,input);
    const invoice={invID:1,invType:'مبيعات',expectedGrandTotal:100};
    await finalizePosReferral(tx,prep,invoice);
    expect(mock.prepare).toHaveBeenCalledWith(tx,input);
    expect(mock.finalize).toHaveBeenCalledWith(tx,prep,invoice);
  });
  it('does not issue a code on a zero-value December invoice',async()=>{
    await finalizePosReferral(tx,{tenantId:'tenant',clientId:7,reservation:null},{invID:1,invType:'مبيعات',expectedGrandTotal:0});
    expect(mock.finalize).not.toHaveBeenCalled();
  });
  it.each(['src/apps/pos/internal/legacySaleCreateAdapter.ts','src/lib/sales/legacyRouteSaleCreate.ts'])('wires both ends of the existing writer %s',file=>{
    const s=fs.readFileSync(file,'utf8');
    expect(s.indexOf('await preparePosReferral(transaction, input)')).toBeLessThan(s.indexOf('await allocateInvID'));
    expect(s.indexOf('await finalizePosReferral(transaction, referral')).toBeGreaterThan(s.indexOf('await confirmStagingDecemberReferral'));
    expect(s).toContain('await finalizePosReferral(transaction, referral');
  });
});
