import 'server-only';

import { getPool, sql } from '@/lib/db';
import type { Request as SqlRequest } from 'mssql';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';
import type {AttendanceNoticeIntent} from '@/lib/reports/unifiedAttendanceNoticeDraft';
import type {UnifiedLateCaseActor} from '@/lib/reports/unifiedLateCaseTransactionDraft';

/**
 * Serialize all mutations for a single employee/branch/work date. Keep the
 * ledger debit/void and case state in the SAME SQL transaction.
 */
export type LateCaseDb = { request: () => SqlRequest; deferNotice?: (notice:AttendanceNoticeIntent)=>Promise<void> };

export async function withLateDeductionCaseLock<T>(
  key: { empId: number; branchId: number; workDate: string },
  callback: (db: LateCaseDb) => Promise<T>,
  context?:UnifiedLateCaseActor,
): Promise<T> {
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  const enabled=UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&key.workDate.slice(0,7)>='2026-12';
  if(enabled&&!context)throw Error('Attendance accounting actor unavailable');
  if(enabled)await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);else await tx.begin();
  let noticeIds:number[]=[];
  let value:T;
  try {
    const draft=enabled?await import('@/lib/reports/unifiedLateCaseTransactionDraft'):null;
    const scope=draft&&context?await draft.prepareUnifiedLateCaseScopeDraft(tx,key,context):null;
    const resource = `late-deduction:${key.empId}:${key.branchId}:${key.workDate}`;
    const result = await new sql.Request(tx)
      .input('resource', sql.NVarChar(255), resource)
      .query(`
        DECLARE @result INT;
        EXEC @result = sp_getapplock
          @Resource = @resource,
          @LockMode = N'Exclusive',
          @LockOwner = N'Transaction',
          @LockTimeout = 15000;
        SELECT @result AS LockResult;
      `);
    if (Number(result.recordset[0]?.LockResult ?? -1) < 0) {
      throw new Error('Late deduction transaction lock not acquired');
    }
    if(draft&&scope&&context){const result=await draft.runUnifiedLateCaseDraft(tx,scope,key,context,callback);value=result.value;noticeIds=result.noticeIds;}
    else {const db: LateCaseDb = { request: () => new sql.Request(tx) };value=await callback(db);}
    await tx.commit();
  } catch (error) {
    try { await tx.rollback(); } catch { /* already rolled back */ }
    throw error;
  }
  // Financial transaction is committed. Never let provider failure roll it back.
  if(noticeIds.length){
    const {dispatchUnifiedAttendanceNoticeDraft}=await import('@/lib/reports/unifiedAttendanceNoticeDraft');
    const {sendLateDeductionWhatsApp}=await import('./whatsapp');
    for(const id of noticeIds)try{await dispatchUnifiedAttendanceNoticeDraft(pool,id,sendLateDeductionWhatsApp);}catch(err){console.warn('[late-deduction] committed notice delivery requires review:',id);}
  }
  return value;
}
