import {
  canonicalUnifiedExpenseIntent, assertUnifiedExpenseReplay, planUnifiedEmployeeExpense,
  type UnifiedExpenseIntent, type EmployeeExpenseScope, type ExpenseSourceSlice, type UnifiedExpensePlan,
} from './unifiedEmployeeExpenseAllocation';

/** Draft port contract only. No production adapters invoke this module.
 * A real adapter must own one SERIALIZABLE SQL transaction, obtain scope locks,
 * prove session/operational permissions and exact linked ledger evidence, and
 * append immutable source consumption rows before commit. */
export type ImmutableExpenseReceipt={
  fingerprint:string;cashMoveId:number;ledgerDebitId:number;allocationEventId:number;reversed:boolean;
};
export type PostedExpenseProof={
  scope:EmployeeExpenseScope;amountMinor:number;cashMoveId:number;ledgerDebitId:number;ledgerCashMoveId:number;
  direction:'debit';entryReason:'advance';
};
export interface LockedExpenseTransaction {
  /** Authenticates signed operator and authorized tenant/employee/branch/month;
   * acquires tenant/request and all relevant source/product scope locks.
   * No creation side-effect, and no new-open-shift requirement for replay. */
  authorizeAndAcquireScopeLocks(intent:UnifiedExpenseIntent):Promise<void>;
  /** Tenant/request indexed exact historical receipt, including proved reversal state. */
  findReceipt(tenantId:string,requestId:string):Promise<ImmutableExpenseReceipt|null>;
  /** For new processing only: exact live day/shift, expense policy, category and method. */
  assertNewWriteOperationalContext(intent:UnifiedExpenseIntent):Promise<void>;
  readLockedSourceProjection(scope:EmployeeExpenseScope):Promise<{balanceBeforeMinor:number;sources:ReadonlyArray<ExpenseSourceSlice>}>;
  /** Exactly one existing canonical expense write with exact linked employee ledger debit. */
  postOneCanonicalExpense(intent:UnifiedExpenseIntent):Promise<PostedExpenseProof>;
  readLockedBalance(scope:EmployeeExpenseScope):Promise<number>;
  /** Persist event + ordered source slices with exact active availability and uniqueness proof;
   * cannot insert an extra cash move/debit or make source consumption editable. */
  appendImmutableReceiptAndSlices(intent:UnifiedExpenseIntent,fingerprint:string,posted:PostedExpenseProof,plan:UnifiedExpensePlan):Promise<ImmutableExpenseReceipt>;
}
export interface UnifiedExpenseDraftPorts {
  /** Commit only when callback succeeds. Roll back all cash, ledger and evidence on any failure. */
  withSerializableTransaction<T>(run:(tx:LockedExpenseTransaction)=>Promise<T>):Promise<T>;
}

function assertPostedExpense(intent:UnifiedExpenseIntent,posted:PostedExpenseProof,fingerprint:string):void {
  if(canonicalUnifiedExpenseIntent({...intent,scope:posted.scope})!==fingerprint||
    posted.amountMinor!==intent.amountMinor||posted.direction!=='debit'||posted.entryReason!=='advance'||
    !Number.isSafeInteger(posted.cashMoveId)||posted.cashMoveId<=0||
    !Number.isSafeInteger(posted.ledgerDebitId)||posted.ledgerDebitId<=0||
    posted.ledgerCashMoveId!==posted.cashMoveId)throw Error('Canonical expense ledger/cash proof mismatch');
}

export async function createUnifiedExpenseDraft(ports:UnifiedExpenseDraftPorts,intent:UnifiedExpenseIntent){
  const fingerprint=canonicalUnifiedExpenseIntent(intent);
  return ports.withSerializableTransaction(async tx=>{
    await tx.authorizeAndAcquireScopeLocks(intent);
    const prior=await tx.findReceipt(intent.scope.tenantId.toLowerCase(),intent.requestId.toLowerCase());
    if(prior!==null){
      assertUnifiedExpenseReplay(intent,prior);
      return {kind:'replayed' as const,receipt:prior};
    }
    await tx.assertNewWriteOperationalContext(intent);
    const projection=await tx.readLockedSourceProjection(intent.scope);
    const plan=planUnifiedEmployeeExpense({scope:intent.scope,amountMinor:intent.amountMinor,...projection});
    const posted=await tx.postOneCanonicalExpense(intent);
    assertPostedExpense(intent,posted,fingerprint);
    if(await tx.readLockedBalance(intent.scope)!==plan.balanceAfterMinor)throw Error('Employee balance does not reconcile after canonical expense');
    const receipt=await tx.appendImmutableReceiptAndSlices(intent,fingerprint,posted,plan);
    assertUnifiedExpenseReplay(intent,receipt);
    if(receipt.reversed||receipt.cashMoveId!==posted.cashMoveId||receipt.ledgerDebitId!==posted.ledgerDebitId)
      throw Error('New immutable receipt does not match canonical expense');
    return {kind:'recorded' as const,receipt,plan};
  });
}
