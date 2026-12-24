import 'server-only';

import { getPool, sql } from '@/lib/db';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';

export const NONCASH_DEDUCTION_REF_PREFIX = 'NoncashDeduction:';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Action = 'create' | 'edit' | 'void';
export class NoncashDeductionError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export type DeductionCommand = {
  action: Action; key: string; employeeId: number; entryDate: string; amount: number;
  notes: string; originalId: number | null; expectedAmount: number | null;
};
const validId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 2147483647;
const validAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 9999999999.99 && Math.abs(v * 100 - Math.round(v * 100)) < 0.001;
export function parseNoncashDeduction(action: Action, key: string | null, body: Record<string, unknown>): DeductionCommand {
  if (!key || !UUID.test(key)) throw new NoncashDeductionError(400, 'معرف العملية مطلوب لإعادة المحاولة بأمان');
  if (!validId(body.employeeId) || !validAmount(body.amount) ||
      typeof body.entryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.entryDate) ||
      !Number.isFinite(Date.parse(body.entryDate)) || new Date(body.entryDate).toISOString().slice(0,10) !== body.entryDate ||
      typeof body.notes !== 'string' || !body.notes.trim() || body.notes.trim().length > 300) {
    throw new NoncashDeductionError(400, 'بيانات الخصم أو سببه غير صالحة');
  }
  if (['paymentMethodId','branchId','BranchID','payrollMonth','cashMoveId','CashMoveID','shiftMoveId'].some(k=>Object.prototype.hasOwnProperty.call(body,k))) {
    throw new NoncashDeductionError(400, 'الخصم الدفتري لا يقبل طريقة دفع أو ملكية خزنة');
  }
  if (action !== 'create' && (!validId(body.originalId) || !validAmount(body.expectedAmount))) {
    throw new NoncashDeductionError(400, 'رقم الخصم الأصلي ومبلغه المتوقع مطلوبان');
  }
  if (action === 'void' && body.expectedAmount !== body.amount) throw new NoncashDeductionError(400, 'مبلغ الإلغاء يجب أن يطابق الخصم الأصلي');
  if (action === 'create' && (body.originalId != null || body.expectedAmount != null)) throw new NoncashDeductionError(400, 'لا يجوز ربط إنشاء خصم بقيد سابق');
  return {
    action, key:key.toLowerCase(), employeeId:body.employeeId, entryDate:body.entryDate, amount:body.amount,
    notes:body.notes.trim(), originalId:action==='create'?null:body.originalId as number,
    expectedAmount:action==='create'?null:body.expectedAmount as number,
  };
}

/** No treasury rows even when dual-write/legacy cash flags are enabled. Old cash deductions are not mutable here. */
export const NONCASH_DEDUCTION_MUTATION_SQL = `
  DECLARE @LockResult int;
  EXEC @LockResult=sys.sp_getapplock @Resource=@RefType, @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=10000;
  IF @LockResult < 0 THROW 51001, 'deduction operation lock unavailable', 1;

  IF NOT EXISTS (
    SELECT 1 FROM dbo.TblEmp e WITH (UPDLOCK,HOLDLOCK)
    JOIN dbo.TblEmpBranchAssignment a WITH (UPDLOCK,HOLDLOCK) ON a.EmpID=e.EmpID
    JOIN dbo.TblBranch b WITH (UPDLOCK,HOLDLOCK) ON b.BranchID=a.BranchID
    WHERE e.EmpID=@EmpID AND e.TenantId=@Tenant AND ISNULL(e.isActive,1)=1
      AND a.BranchID=@Branch AND a.IsActive=1 AND b.IsActive=1
      AND a.EffectiveFrom<=@EntryDate AND (a.EffectiveTo IS NULL OR a.EffectiveTo>=@EntryDate)
      AND EXISTS (SELECT 1 FROM dbo.Location loc WHERE loc.TenantId=@Tenant AND loc.LegacyBranchId=@Branch)
  ) BEGIN SELECT N'FORBIDDEN' AS Outcome; RETURN; END;

  -- A create/edit request is represented by the immutable new row. A void request is represented
  -- by its immutable VoidReason marker on the old row. Both retain the initiating actor.
  DECLARE @ReplayId int, @ReplayCount int;
  SELECT @ReplayId=MAX(ID), @ReplayCount=COUNT(*) FROM dbo.TblEmpLedgerEntry WITH (UPDLOCK,HOLDLOCK)
    WHERE RefType=@RefType AND EntryReason=N'deduction' AND CashMoveID IS NULL;
  IF @ReplayCount>1 BEGIN SELECT N'CONFLICT' AS Outcome; RETURN; END;
  IF @ReplayId IS NOT NULL BEGIN
    IF @Action IN (N'create',N'edit') AND EXISTS (
      SELECT 1 FROM dbo.TblEmpLedgerEntry d
      WHERE d.ID=@ReplayId AND d.BranchID=@Branch AND d.EmpID=@EmpID AND d.EntryDate=@EntryDate
        AND d.PayrollMonth=@Month AND d.Amount=@Amount AND d.EntryDirection=N'debit'
        AND d.CreatedByUserID=@Actor AND d.Notes COLLATE Latin1_General_100_BIN2=@Notes COLLATE Latin1_General_100_BIN2
        AND ((@Action=N'create' AND d.RefID IS NULL) OR (@Action=N'edit' AND d.RefID=@OriginalID
          AND EXISTS (SELECT 1 FROM dbo.TblEmpLedgerEntry old WHERE old.ID=@OriginalID
            AND old.BranchID=@Branch AND old.EmpID=@EmpID AND old.EntryDate=@EntryDate AND old.PayrollMonth=@Month
            AND old.CashMoveID IS NULL AND old.EntryReason=N'deduction' AND old.EntryDirection=N'debit'
            AND old.Amount=@ExpectedAmount AND old.IsVoided=1
            AND old.VoidReason COLLATE Latin1_General_100_BIN2=@VoidMarker COLLATE Latin1_General_100_BIN2)))
    ) SELECT N'REPLAY' AS Outcome, @ReplayId AS LedgerEntryId;
    ELSE SELECT N'CONFLICT' AS Outcome;
    RETURN;
  END;

  DECLARE @VoidReplayId int, @VoidReplayCount int;
  SELECT @VoidReplayId=MAX(ID), @VoidReplayCount=COUNT(*) FROM dbo.TblEmpLedgerEntry WITH (UPDLOCK,HOLDLOCK)
    WHERE VoidReason LIKE @VoidPrefix + N'%' AND EntryReason=N'deduction' AND CashMoveID IS NULL;
  IF @VoidReplayCount>1 BEGIN SELECT N'CONFLICT' AS Outcome; RETURN; END;
  IF @VoidReplayId IS NOT NULL BEGIN
    IF @Action=N'void' AND @VoidReplayId=@OriginalID AND EXISTS (
      SELECT 1 FROM dbo.TblEmpLedgerEntry d WHERE d.ID=@VoidReplayId AND d.BranchID=@Branch AND d.EmpID=@EmpID
        AND d.EntryDate=@EntryDate AND d.PayrollMonth=@Month AND d.Amount=@ExpectedAmount
        AND d.EntryDirection=N'debit' AND d.RefType LIKE N'NoncashDeduction:%' AND d.IsVoided=1
        AND d.VoidReason COLLATE Latin1_General_100_BIN2=@VoidMarker COLLATE Latin1_General_100_BIN2
    ) SELECT N'REPLAY' AS Outcome, @VoidReplayId AS LedgerEntryId;
    ELSE SELECT N'CONFLICT' AS Outcome;
    RETURN;
  END;

  IF @EntryDate>@CurrentDate OR @Month<>CONVERT(nvarchar(7),@CurrentDate,126)
    OR EXISTS (SELECT 1 FROM dbo.TblEmpBranchWorkDayClose WITH (UPDLOCK,HOLDLOCK)
      WHERE BranchID=@Branch AND WorkDate=@EntryDate AND State<>N'OPEN')
  BEGIN SELECT N'CLOSED' AS Outcome; RETURN; END;

  IF @Action<>N'create' BEGIN
    UPDATE dbo.TblEmpLedgerEntry WITH (UPDLOCK,HOLDLOCK) SET
      IsVoided=1, VoidReason=@VoidMarker, UpdatedAt=SYSDATETIME()
    WHERE ID=@OriginalID AND BranchID=@Branch AND EmpID=@EmpID AND EntryDate=@EntryDate
      AND PayrollMonth=@Month AND Amount=@ExpectedAmount AND IsVoided=0
      AND EntryDirection=N'debit' AND EntryReason=N'deduction' AND CashMoveID IS NULL
      AND RefType LIKE N'NoncashDeduction:%';
    IF @@ROWCOUNT<>1 BEGIN SELECT N'CONFLICT' AS Outcome; RETURN; END;
    IF @Action=N'void' BEGIN SELECT N'VOIDED' AS Outcome, @OriginalID AS LedgerEntryId; RETURN; END;
  END;

  DECLARE @InsertedIds TABLE (ID int NOT NULL);
  INSERT dbo.TblEmpLedgerEntry
    (BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount, PayrollMonth,
      RefType, RefID, CashMoveID, AttendanceID, Notes, IsVoided, CreatedByUserID, CreatedAt)
    OUTPUT INSERTED.ID INTO @InsertedIds(ID)
    VALUES (@Branch,@EmpID,@EntryDate,N'debit',N'deduction',@Amount,@Month,
      @RefType,@OriginalID,NULL,NULL,@Notes,0,@Actor,SYSDATETIME());
  SELECT N'CREATED' AS Outcome,ID AS LedgerEntryId FROM @InsertedIds;
`;

export async function mutateNoncashDeduction(command: DeductionCommand, scope: {
  tenantId: string; branchId: number; actorId: number; currentDate: string;
}) {
  if (!isEmployeeLedgerDualWriteEnabled()) throw new NoncashDeductionError(503,'دفتر الموظفين غير مفعل — لم يسجل أي خصم');
  const db=await getPool();
  const tx=new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const refType=NONCASH_DEDUCTION_REF_PREFIX+command.key;
    const voidPrefix=refType+':';
    const voidMarker=voidPrefix+command.action+':actor='+scope.actorId+':'+command.notes;
    const result=await new sql.Request(tx)
      .input('RefType',sql.NVarChar(80),refType)
      .input('VoidPrefix',sql.NVarChar(100),voidPrefix)
      .input('VoidMarker',sql.NVarChar(500),voidMarker)
      .input('Tenant',sql.UniqueIdentifier,scope.tenantId)
      .input('Branch',sql.Int,scope.branchId)
      .input('Actor',sql.Int,scope.actorId)
      .input('CurrentDate',sql.Date,scope.currentDate)
      .input('Action',sql.NVarChar(10),command.action)
      .input('EmpID',sql.Int,command.employeeId)
      .input('EntryDate',sql.Date,command.entryDate)
      .input('Month',sql.NVarChar(7),command.entryDate.slice(0,7))
      .input('Amount',sql.Decimal(12,2),command.amount)
      .input('Notes',sql.NVarChar(500),command.notes)
      .input('OriginalID',sql.Int,command.originalId)
      .input('ExpectedAmount',sql.Decimal(12,2),command.expectedAmount)
      .query(NONCASH_DEDUCTION_MUTATION_SQL);
    const row=result.recordset[0];
    if(row?.Outcome==='FORBIDDEN') throw new NoncashDeductionError(403,'الموظف غير متاح في الفرع المصرح');
    if(row?.Outcome==='CLOSED') throw new NoncashDeductionError(409,'فترة الخصم مغلقة أو ليست من الشهر الحالي');
    if(row?.Outcome==='CONFLICT') throw new NoncashDeductionError(409,'تعارض الخصم مع العملية الأصلية أو رقم الطلب — راجع الدفتر');
    if(!['CREATED','VOIDED','REPLAY'].includes(row?.Outcome) || !validId(row?.LedgerEntryId)) throw new Error('Unexpected noncash deduction result');
    await tx.commit();
    return {success:true,ledgerEntryId:row.LedgerEntryId,replayed:row.Outcome==='REPLAY',cashMoveId:null};
  } catch(err) { try { await tx.rollback(); } catch { /* already rolled back */ } throw err; }
}
