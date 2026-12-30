import assert from 'node:assert/strict';
import { it } from 'vitest';
import { createUnifiedExpenseDraft, type UnifiedExpenseDraftPorts, type LockedExpenseTransaction } from '../unifiedEmployeeExpenseDraftTransaction';
import { canonicalUnifiedExpenseIntent, type UnifiedExpenseIntent } from '../unifiedEmployeeExpenseAllocation';

const scope={tenantId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',employeeId:21,branchId:3,payrollMonth:'2026-12'};
const request:UnifiedExpenseIntent={scope,requestId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',amountMinor:1500,paymentMethodId:1,categoryId:5,businessDayId:81,shiftMoveId:6,notes:'مصروف'};
const fixture=(options:{replay?:boolean;wrongCash?:boolean;badBalance?:boolean;persistFail?:boolean;reversed?:boolean}={})=>{
 const calls:string[]=[];let committed=false,rolledBack=false;let actualBalance=2000;
 let stored:Awaited<ReturnType<LockedExpenseTransaction['findReceipt']>>=options.replay?{fingerprint:canonicalUnifiedExpenseIntent(request),cashMoveId:10,ledgerDebitId:11,allocationEventId:12,reversed:!!options.reversed}:null;
 const tx:LockedExpenseTransaction={
  async authorizeAndAcquireScopeLocks(){calls.push('auth-lock');},
  async findReceipt(){calls.push('find');return stored;},
  async assertNewWriteOperationalContext(){calls.push('operational');},
  async readLockedSourceProjection(){calls.push('read-sources');return {balanceBeforeMinor:actualBalance,sources:[{
    scope,sourceSliceId:1,creditEntryId:1,creditDirection:'credit',kind:'product_target',
    creditMinor:2000,originalSliceMinor:2000,netCapacityMinor:2000,consumedMinor:0,
    costCenter:'retail-product',originCreditEntryId:1,originScope:scope
  }]};},
  async postOneCanonicalExpense(){calls.push('post-once');actualBalance-=1500;return {
    scope,amountMinor:options.wrongCash?1501:1500,cashMoveId:10,ledgerDebitId:11,ledgerCashMoveId:10,
    direction:'debit',entryReason:'advance',
  };},
  async readLockedBalance(){calls.push('read-balance');return options.badBalance?actualBalance+1:actualBalance;},
  async appendImmutableReceiptAndSlices(intent,fingerprint,posted,plan){
    calls.push('append');if(options.persistFail)throw Error('write failed');
    assert.equal(plan.slices.reduce((s,x)=>s+x.amountMinor,0),intent.amountMinor);
    stored={fingerprint,cashMoveId:posted.cashMoveId,ledgerDebitId:posted.ledgerDebitId,allocationEventId:12,reversed:false};
    return stored;
  }
 };
 const ports:UnifiedExpenseDraftPorts={async withSerializableTransaction(run){
   try{let v=await run(tx);committed=true;return v;}catch(e){rolledBack=true;actualBalance=2000;throw e;}
 }};
 return {ports,calls,state:()=>({committed,rolledBack,actualBalance})};
};
it('locks/authenticates first, reads sources, posts one expense and appends immutable proof, checks exact balance',async()=>{
 const f=fixture();
 const r=await createUnifiedExpenseDraft(f.ports,request);
 assert.equal(r.kind,'recorded');assert.equal(r.receipt.cashMoveId,10);
 assert.deepEqual(f.calls,['auth-lock','find','operational','read-sources','post-once','read-balance','append']);
 assert.deepEqual(f.state(),{committed:true,rolledBack:false,actualBalance:500});
});
it('matching replay needs authorization, returns original receipt without allocating or requiring new operational context',async()=>{
 const f=fixture({replay:true,reversed:true});
 const r=await createUnifiedExpenseDraft(f.ports,request);
 assert.equal(r.kind,'replayed');assert.equal(r.receipt.reversed,true);
 assert.deepEqual(f.calls,['auth-lock','find']);
});
it('conflicting replay never posts another cash move',async()=>{
 const f=fixture({replay:true});
 await assert.rejects(()=>createUnifiedExpenseDraft(f.ports,{...request,amountMinor:1501}));
 assert.deepEqual(f.calls,['auth-lock','find']);
});
it('mismatched debit amount or final balance or failed proof insertion aborts the caller transaction',async()=>{
 for(const options of [{wrongCash:true},{badBalance:true},{persistFail:true}]){
  const f=fixture(options);await assert.rejects(()=>createUnifiedExpenseDraft(f.ports,request));
  assert.equal(f.calls.filter(x=>x==='post-once').length,1);
  assert.deepEqual(f.state(),{committed:false,rolledBack:true,actualBalance:2000});
 }
});