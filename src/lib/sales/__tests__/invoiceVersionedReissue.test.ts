import {describe,it,expect,vi} from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({sql:{}}));
vi.mock('@/lib/branch/operationalGates',()=>({lockOperationalWrite:vi.fn()}));
vi.mock('@/lib/sales/transferInvoiceBranch',()=>({assertInvoiceOwnershipUnchanged:vi.fn()}));
vi.mock('@/lib/clearingMethod',()=>({resolveSplitPaymentConfig:vi.fn()}));
import {isExactReissuePayload,versionToken,proveVersionedReissue,createVersionIntent} from '../invoiceVersionedReissue';
const snapshot={header:{ClientID:7,GrandTotal:800,SubTotal:800,Dis:0,DisVal:0,TotalBonus:0},details:[{ProID:1057,EmpID:9,SPrice:800,SValue:800,SPriceAfterDis:800,Qty:1,Dis:0,DisVal:0,Bonus:0,ProType:'serv'}],payments:[{PaymentMethodID:1,PayValue:800}],cashMoves:[{ID:91,GrandTolal:800,PaymentMethodID:1,inOut:'in'}],loyaltyEntries:[]};
const body={clientId:7,items:[{proId:1057,empId:9,sPrice:800,qty:1,dis:0,disVal:0,bonus:0}],dis:0,disVal:0};
const state={revision:0,priorEventId:null,priorAuditId:null};
const proof={total:800,paymentMethodId:1,allocations:[{paymentMethodId:1,amount:800}],cashIds:[91],cashTotal:800};
describe('same receipt version reissue',()=>{
 it('exact payload does not need financial or stock/target mutation',()=>{
  expect(isExactReissuePayload(snapshot,body)).toBe(true);
  expect(isExactReissuePayload(snapshot,{...body,items:[{...body.items[0],empId:10}]})).toBe(false);
  expect(isExactReissuePayload(snapshot,{...body,items:[{...body.items[0],proId:1058}]})).toBe(false);
 });
 it('proof same existing ID and cash, adjacent immutable version, exact no-mutation ledger stable',()=>{
  const intent=createVersionIntent({...body,versionRequestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',expectedRevisionToken:versionToken(snapshot,state)});
  const args={intent,state,before:snapshot,after:structuredClone(snapshot),proof,pendingTargetScopes:0,willRecalculateLoyalty:false,noMutation:true};
  expect(proveVersionedReissue(args)).toMatchObject({revisionBefore:0,revisionAfter:1,ledgerStable:true,sameReceiptVerified:true,noMutation:true});
  expect(()=>proveVersionedReissue({...args,state:{...state,revision:1}})).toThrow();
  const changed=structuredClone(snapshot);changed.cashMoves[0]!.GrandTolal=799;expect(()=>proveVersionedReissue({...args,after:changed,noMutation:false})).toThrow();
  const revised=structuredClone(snapshot);revised.details[0]!.EmpID=10;
  expect(proveVersionedReissue({...args,after:revised,noMutation:false,pendingTargetScopes:1})).toMatchObject({ledgerStable:false,sameReceiptVerified:true});
 });
});
