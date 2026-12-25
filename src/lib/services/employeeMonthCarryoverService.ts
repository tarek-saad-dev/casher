import 'server-only';
import { productTargetFeatureScope } from '@/lib/sales/productTargetReleasePolicy';
import { readProductWithdrawalPurpose } from '@/lib/services/productTargetWithdrawalPurpose';
import { getPool, sql } from '@/lib/db';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { getEmployeeMonthlyBranchBalance } from '@/lib/services/employeeLedgerService';
import { getCairoCalendarDate } from '@/lib/businessDate';
import { planEmployeeMonthCarryover, MONTH_CARRYOVER_REF_PREFIX } from '@/lib/hr/employeeMonthCarryover';

export class MonthCarryoverError extends Error {}
/** Until a typed product claim rollover exists, don't move or reverse a
 * generic settlement when either month contains a nonzero product residual.
 * Exact original replay is still read-only and occurs before this gate. */
export async function assertProductCarryoverPurposeClear(tx:sql.Transaction,p:{tenantId:string;userId:number;empId:number;branchId:number;months:string[]}){
  for(const month of [...new Set(p.months)].sort()){
    let purpose:Awaited<ReturnType<typeof readProductWithdrawalPurpose>>;
    try{
      purpose=await readProductWithdrawalPurpose(tx,{tenantId:p.tenantId,actorUserId:p.userId,branchId:p.branchId},p.empId,month,true);
    }catch{
      throw new MonthCarryoverError('تعذر إثبات فصل تارجت المنتجات في شهر '+month+'؛ لم يتم ترحيل أي رصيد.');
    }
    if(purpose.available&&purpose.capacity.outstandingMinor!==0)
      throw new MonthCarryoverError('شهر '+month+' يتضمن مستحق أو تسوية تارجت المنتجات لم تُقفل؛ يلزم ترحيل منتجات مستقل قبل تنفيذ الترحيل العادي.');
  }
}
/** With reviewed typed rollover enabled, ordinary withdrawal capacity excludes
 * the funded product claim instead of blocking an unrelated ordinary balance. */
export async function ordinaryMonthCarryoverCapacity(tx:sql.Transaction,p:{tenantId:string;userId:number;empId:number;branchId:number;sourceMonth:string;destinationMonth:string}){
 if(!productTargetFeatureScope({tenantId:p.tenantId,branchId:p.branchId})||process.env.PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED!=='true'){
  await assertProductCarryoverPurposeClear(tx,{...p,months:[p.sourceMonth,p.destinationMonth]});
  return null;
 }
 const current=await readProductWithdrawalPurpose(tx,{tenantId:p.tenantId,actorUserId:p.userId,branchId:p.branchId},p.empId,p.sourceMonth,true);
 if(!current.available)throw new MonthCarryoverError('تعذر إثبات فصل تارجت المنتجات');
 return current.capacity.ordinaryCapacityMinor/100;
}
export type MonthCarryoverCommand = {
  tenantId:string; userId:number; empId:number; branchId:number;
  sourceMonth:string; destinationMonth:string; amount:number;
  expectedSourceBalance:number; expectedDestinationBalance:number; requestKey:string;
};


/** A paired noncash settlement, not a salary accrual or actual treasury receipt. */
export async function applyEmployeeMonthCarryover(tx:sql.Transaction,p:MonthCarryoverCommand) {
  if(!isEmployeeLedgerDualWriteEnabled()) throw new MonthCarryoverError('دفتر الموظفين غير مفعّل');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.requestKey)) {
    throw new MonthCarryoverError('معرف العملية غير صالح');
  }
  if(!Number.isSafeInteger(p.empId)||p.empId<=0||!Number.isSafeInteger(p.branchId)||p.branchId<=0||
    p.sourceMonth>getCairoCalendarDate().slice(0,7)) throw new MonthCarryoverError('راجع الموظف والفرع وشهر المصدر');
  const expected=planEmployeeMonthCarryover({
    sourceMonth:p.sourceMonth,destinationMonth:p.destinationMonth,
    sourceBalance:p.expectedSourceBalance,destinationBalance:p.expectedDestinationBalance,amount:p.amount,
  });
  const ref=MONTH_CARRYOVER_REF_PREFIX+p.requestKey.toLowerCase();
  const req=()=>new sql.Request(tx).input('emp',sql.Int,p.empId).input('branch',sql.Int,p.branchId);
    const employee=await req().input('tenant',sql.UniqueIdentifier,p.tenantId).query(`
      SELECT e.EmpID FROM dbo.TblEmp e WITH (UPDLOCK,HOLDLOCK)
      WHERE e.EmpID=@emp AND e.TenantId=@tenant AND EXISTS(
        SELECT 1 FROM dbo.Location l JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId
        WHERE l.LegacyBranchId=@branch AND l.TenantId=@tenant AND b.IsActive=1)
    `);
    if(!employee.recordset.length) throw new MonthCarryoverError('الموظف أو الفرع غير متاح');
    const existing=await req().input('ref',sql.NVarChar(80),ref).query(`
      SELECT ID,PayrollMonth,EntryDirection,EntryReason,Amount,IsVoided,CashMoveID
      FROM dbo.TblEmpLedgerEntry WITH (UPDLOCK,HOLDLOCK)
      WHERE EmpID=@emp AND BranchID=@branch AND RefType=@ref
    `);
    if(existing.recordset.length){
      const rows=existing.recordset;
      const debit=rows.find(r=>r.EntryDirection==='debit'&&r.PayrollMonth===p.sourceMonth);
      const credit=rows.find(r=>r.EntryDirection==='credit'&&r.PayrollMonth===p.destinationMonth);
      if(rows.length!==2||!debit||!credit||rows.some(r=>r.IsVoided||r.CashMoveID!=null||r.EntryReason!=='settlement'||Number(r.Amount)!==p.amount)) {
        throw new MonthCarryoverError('معرف العملية مرتبط بترحيل مختلف أو غير مكتمل');
      }
      return {success:true,reference:ref,sourceEntryId:Number(debit.ID),destinationEntryId:Number(credit.ID),amount:p.amount,idempotentReplay:true};
    }
    const ordinaryCapacity=await ordinaryMonthCarryoverCapacity(tx,p);
    if(ordinaryCapacity!==null&&p.amount>ordinaryCapacity)throw new MonthCarryoverError('مبلغ الترحيل يتجاوز الرصيد العادي المتاح؛ اختر تارجت المنتجات مستقلًا.');
    // Match the existing monthly payroll lock contract when the legacy table exists.
    for(const month of [p.sourceMonth,p.destinationMonth]){
      const result=await req().input('y',sql.Int,Number(month.slice(0,4))).input('m',sql.Int,Number(month.slice(5))).query(`
        DECLARE @locked bit=0;
        IF OBJECT_ID(N'dbo.TblPayrollMonth',N'U') IS NOT NULL
          EXEC sp_executesql N'SELECT @locked=CASE WHEN EXISTS(SELECT 1 FROM dbo.TblPayrollMonth WITH (UPDLOCK,HOLDLOCK)
            WHERE [Year]=@yy AND [Month]=@mm AND ISNULL([Status],N'''')<>N''open'') THEN 1 ELSE 0 END',
            N'@yy int,@mm int,@locked bit OUTPUT',@y,@m,@locked OUTPUT;
        SELECT @locked AS Locked;
      `);
      if(result.recordset[0]?.Locked) throw new MonthCarryoverError('أحد شهور المرتبات مقفول');
    }
    const sourceBalance=await getEmployeeMonthlyBranchBalance(p.empId,p.branchId,p.sourceMonth,tx);
    const destinationBalance=await getEmployeeMonthlyBranchBalance(p.empId,p.branchId,p.destinationMonth,tx);
    if(sourceBalance!==expected.sourceBefore||destinationBalance!==expected.destinationBefore) {
      throw new MonthCarryoverError('تغير الرصيد بعد المعاينة؛ أعد المعاينة قبل التأكيد');
    }
    const projection=planEmployeeMonthCarryover({...p,sourceBalance,destinationBalance});
    const inserted=await req().input('ref',sql.NVarChar(80),ref)
      .input('amount',sql.Decimal(12,2),projection.amount).input('user',sql.Int,p.userId)
      .input('source',sql.NVarChar(7),p.sourceMonth).input('destination',sql.NVarChar(7),p.destinationMonth)
      .input('sourceDate',sql.Date,projection.sourceDate).input('destinationDate',sql.Date,projection.destinationDate)
      .input('outNote',sql.NVarChar(500),'ترحيل رصيد إلى '+p.destinationMonth+' (مصروف دفتري)')
      .input('inNote',sql.NVarChar(500),'رصيد مرحّل من '+p.sourceMonth+' (إيراد دفتري)')
      .query(`
        DECLARE @entries TABLE (ID int, Direction nvarchar(10));
        INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,
          RefType,RefID,CashMoveID,AttendanceID,Notes,IsVoided,CreatedByUserID,CreatedAt)
        OUTPUT INSERTED.ID, INSERTED.EntryDirection INTO @entries
        VALUES(@branch,@emp,@sourceDate,N'debit',N'settlement',@amount,@source,@ref,NULL,NULL,NULL,@outNote,0,@user,SYSDATETIME()),
              (@branch,@emp,@destinationDate,N'credit',N'settlement',@amount,@destination,@ref,NULL,NULL,NULL,@inNote,0,@user,SYSDATETIME());
        SELECT ID,Direction FROM @entries;
      `);
    const debit=inserted.recordset.find(r=>r.Direction==='debit');
    const credit=inserted.recordset.find(r=>r.Direction==='credit');
    if(!debit||!credit||inserted.recordset.length!==2) throw new MonthCarryoverError('تعذر تسجيل القيدين');
    const sourceAfter=await getEmployeeMonthlyBranchBalance(p.empId,p.branchId,p.sourceMonth,tx);
    const destinationAfter=await getEmployeeMonthlyBranchBalance(p.empId,p.branchId,p.destinationMonth,tx);
    if(sourceAfter!==projection.sourceAfter||destinationAfter!==projection.destinationAfter) {
      throw new MonthCarryoverError('تعذر مطابقة أرصدة الترحيل');
    }
    return {success:true,reference:ref,sourceEntryId:Number(debit.ID),destinationEntryId:Number(credit.ID),amount:p.amount,idempotentReplay:false,projection};
}

/** Owns the production transaction; the core is also exercised under rollback-only staging. */
export async function executeEmployeeMonthCarryover(p:MonthCarryoverCommand) {
  const db=await getPool();
  const tx=new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const result=await applyEmployeeMonthCarryover(tx,p);
    await tx.commit();
    return result;
  }catch(e){
    try{await tx.rollback();}catch{/* original error */}
    throw e;
  }
}

export type MonthCarryoverReversal = {
  tenantId:string;userId:number;empId:number;branchId:number;reference:string;reason:string;
};
/** Reverse both sides with compensating entries. Never delete or void the original audit trail. */
export async function applyEmployeeMonthCarryoverReversal(tx:sql.Transaction,p:MonthCarryoverReversal) {
  if(!isEmployeeLedgerDualWriteEnabled()) throw new MonthCarryoverError('دفتر الموظفين غير مفعّل');
  const ref=p.reference.toLowerCase().replace(/^monthcarryover:/,MONTH_CARRYOVER_REF_PREFIX);
  const key=ref.slice(MONTH_CARRYOVER_REF_PREFIX.length);
  const reason=p.reason.trim();
  if(!ref.startsWith(MONTH_CARRYOVER_REF_PREFIX)||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key)||
     reason.length<3||reason.length>200)throw new MonthCarryoverError('راجع مرجع الترحيل وسبب العكس');
  const reversalRef=ref+':reverse';
  const req=()=>new sql.Request(tx).input('emp',sql.Int,p.empId).input('branch',sql.Int,p.branchId);
    const employee=await req().input('tenant',sql.UniqueIdentifier,p.tenantId).query(`
      SELECT e.EmpID FROM dbo.TblEmp e WITH (UPDLOCK,HOLDLOCK)
      WHERE e.EmpID=@emp AND e.TenantId=@tenant AND EXISTS(
        SELECT 1 FROM dbo.Location l JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId
        WHERE l.LegacyBranchId=@branch AND l.TenantId=@tenant AND b.IsActive=1)
    `);
    if(!employee.recordset.length)throw new MonthCarryoverError('الموظف أو الفرع غير متاح');
    const result=await req().input('ref',sql.NVarChar(80),ref).input('reverse',sql.NVarChar(80),reversalRef).query(`
      SELECT ID,RefType,PayrollMonth,CONVERT(varchar(10),EntryDate,23) AS EntryDate,
             EntryDirection,EntryReason,Amount,IsVoided,CashMoveID,AttendanceID
      FROM dbo.TblEmpLedgerEntry WITH (UPDLOCK,HOLDLOCK)
      WHERE EmpID=@emp AND BranchID=@branch AND RefType IN(@ref,@reverse)
    `);
    const original=result.recordset.filter(r=>r.RefType===ref);
    const existing=result.recordset.filter(r=>r.RefType===reversalRef);
    const debit=original.find(r=>r.EntryDirection==='debit'),credit=original.find(r=>r.EntryDirection==='credit');
    if(original.length!==2||!debit||!credit||Number(debit.Amount)!==Number(credit.Amount)||
       original.some(r=>r.IsVoided||r.CashMoveID!=null||r.AttendanceID!=null||r.EntryReason!=='settlement'))
      throw new MonthCarryoverError('عملية الترحيل الأصلية غير مكتملة أو غير صالحة');
    const source=String(debit.PayrollMonth),destination=String(credit.PayrollMonth),amount=Number(debit.Amount);
    const plan=planEmployeeMonthCarryover({sourceMonth:source,destinationMonth:destination,sourceBalance:amount,destinationBalance:0,amount});
    if(debit.EntryDate!==plan.sourceDate||credit.EntryDate!==plan.destinationDate)throw new MonthCarryoverError('تواريخ الترحيل الأصلية غير مطابقة');
    if(existing.length){
      if(existing.length!==2||!existing.some(r=>r.EntryDirection==='credit'&&r.PayrollMonth===source)||
         !existing.some(r=>r.EntryDirection==='debit'&&r.PayrollMonth===destination)||
         existing.some(r=>r.IsVoided||r.CashMoveID!=null||r.AttendanceID!=null||r.EntryReason!=='settlement'||Number(r.Amount)!==amount))
        throw new MonthCarryoverError('قيود العكس غير مكتملة');
      return {success:true,reference:reversalRef,amount,idempotentReplay:true};
    }
    const ordinaryCapacity=await ordinaryMonthCarryoverCapacity(tx,{...p,sourceMonth:destination,destinationMonth:source});
    if(ordinaryCapacity!==null&&amount>ordinaryCapacity)throw new MonthCarryoverError('الرصيد العادي المرحل لم يعد متاحًا بالكامل');
    for(const month of [source,destination]){
      const lock=await req().input('y',sql.Int,Number(month.slice(0,4))).input('m',sql.Int,Number(month.slice(5))).query(`
        DECLARE @locked bit=0;
        IF OBJECT_ID(N'dbo.TblPayrollMonth',N'U') IS NOT NULL
          EXEC sp_executesql N'SELECT @locked=CASE WHEN EXISTS(SELECT 1 FROM dbo.TblPayrollMonth WITH (UPDLOCK,HOLDLOCK)
            WHERE [Year]=@yy AND [Month]=@mm AND ISNULL([Status],N'''')<>N''open'') THEN 1 ELSE 0 END',
            N'@yy int,@mm int,@locked bit OUTPUT',@y,@m,@locked OUTPUT;
        SELECT @locked AS Locked;
      `);
      if(lock.recordset[0]?.Locked)throw new MonthCarryoverError('أحد شهور المرتبات مقفول');
    }
    const sourceBefore=await getEmployeeMonthlyBranchBalance(p.empId,p.branchId,source,tx);
    const destBefore=await getEmployeeMonthlyBranchBalance(p.empId,p.branchId,destination,tx);
    if(Math.round(destBefore*100)<Math.round(amount*100))throw new MonthCarryoverError('الرصيد المرحّل لم يعد متاحاً بالكامل في شهر الوجهة');
    const ins=await req().input('ref',sql.NVarChar(80),reversalRef).input('amount',sql.Decimal(12,2),amount)
      .input('user',sql.Int,p.userId).input('source',sql.NVarChar(7),source).input('dest',sql.NVarChar(7),destination)
      .input('sourceDate',sql.Date,plan.sourceDate).input('destDate',sql.Date,plan.destinationDate)
      .input('note',sql.NVarChar(500),'عكس ترحيل رصيد — '+reason).query(`
        DECLARE @entries TABLE(ID int);
        INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,
          RefType,RefID,CashMoveID,AttendanceID,Notes,IsVoided,CreatedByUserID,CreatedAt)
        OUTPUT INSERTED.ID INTO @entries
        VALUES(@branch,@emp,@sourceDate,N'credit',N'settlement',@amount,@source,@ref,NULL,NULL,NULL,@note,0,@user,SYSDATETIME()),
              (@branch,@emp,@destDate,N'debit',N'settlement',@amount,@dest,@ref,NULL,NULL,NULL,@note,0,@user,SYSDATETIME());
        SELECT ID FROM @entries;
      `);
    if(ins.recordset.length!==2)throw new MonthCarryoverError('تعذر تسجيل قيدي العكس');
    const sourceAfter=await getEmployeeMonthlyBranchBalance(p.empId,p.branchId,source,tx);
    const destAfter=await getEmployeeMonthlyBranchBalance(p.empId,p.branchId,destination,tx);
    if(Math.round(sourceAfter*100)!==Math.round(sourceBefore*100)+Math.round(amount*100)||
       Math.round(destAfter*100)!==Math.round(destBefore*100)-Math.round(amount*100))
      throw new MonthCarryoverError('تعذر مطابقة أرصدة العكس');
    return {success:true,reference:reversalRef,amount,idempotentReplay:false};
}

export async function reverseEmployeeMonthCarryover(p:MonthCarryoverReversal) {
  const db=await getPool(),tx=new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const result=await applyEmployeeMonthCarryoverReversal(tx,p);
    await tx.commit();
    return result;
  }catch(e){try{await tx.rollback();}catch{/* original error */}throw e;}
}
