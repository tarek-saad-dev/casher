import fs from 'node:fs';
import {describe,it,expect,vi,beforeEach} from 'vitest';
const mock=vi.hoisted(()=>({prepare:vi.fn(),finalize:vi.fn(),query:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('./programWriterRollbackGuard',()=>({assertRollbackReferralWriterTransaction:vi.fn(async()=>{throw Object.assign(Error('disabled'),{code:'REFERRALS_DISABLED',status:503});})}));
vi.mock('./programWriterRollbackTransaction',()=>({prepareRollbackWriterReferral:vi.fn(),finalizeRollbackWriterReferral:vi.fn()}));
vi.mock('./referralSaleTransaction.service',()=>({prepareReferralSaleTransaction:mock.prepare,finalizeReferralSaleTransaction:mock.finalize}));
vi.mock('@/lib/db',()=>({sql:{UniqueIdentifier:'uuid',Int:'int',Request:class{
  input(){return this;} query(q:string){return mock.query(q);}
}}}));
import {preparePosReferral,finalizePosReferral} from './posReferralTransaction';
import {priceFirstVisitReferral} from './referralCheckoutPolicy';
const tx={} as import('mssql').Transaction;
const line={proId:9,sPrice:200,qty:1,bonus:0,dis:0,disVal:0};
const input={clientId:7,tenantId:'tenant',referralCode:'CUT-0123456789ABCDEF01234567',items:[line],
  computed:priceFirstVisitReferral([line],{}),activeAllocations:[{paymentMethodId:1,amount:100}],headerPaymentMethodId:1,isSplitPayment:false};
describe('shared POS referral transaction',()=>{
  beforeEach(()=>{vi.resetAllMocks();mock.prepare.mockResolvedValue({tenantId:'tenant',clientId:7,reservation:{claimId:1}});mock.query.mockResolvedValue({recordset:[{PaymentID:1}]});});
  it.each([null,{}, {programId:'forged'}])('rejects a dynamic quote before legacy financial preparation',async(dynamicReferralQuote)=>{
    await expect(preparePosReferral(tx,{...input,dynamicReferralQuote})).rejects.toMatchObject({code:'REFERRALS_DISABLED',status:503});
    expect(mock.prepare).not.toHaveBeenCalled();expect(mock.query).not.toHaveBeenCalled();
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
