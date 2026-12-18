import 'server-only';
import { sql } from '@/lib/db';
import type { Transaction } from 'mssql';
import { isEmployeeEligibleForBranchBookings } from '@/lib/branch/bookingQueueOwnership';
import { lockOpenBusinessDay, lockShiftSessionForWrite } from '@/modules/operations/infra/businessDayLock';
import { replaceSaleCashMove, transferLegacySaleCashMove, defaultSaleIdempotencyKey } from '@/apps/treasury/public';
import type { ActorContext } from '@/platform/public';
import { guardDecemberInvoiceMutation } from '@/lib/campaigns/december-exam/stagingInvoiceReferral';

export class InvoiceTransferError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

export function positiveSqlId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

type Ownership = { BranchID: number; BusinessDayID: number | null; ShiftMoveID: number | null; invDate: Date };

export async function readTransferOwnership(tx: Transaction, invoiceId: number, sourceBranchId: number) {
  const result = await new sql.Request(tx)
    .input('invoice', sql.Int, invoiceId).input('source', sql.Int, sourceBranchId)
    .query<Ownership>(`
      SELECT BranchID, BusinessDayID, ShiftMoveID, invDate
      FROM dbo.TblinvServHead WITH (UPDLOCK,HOLDLOCK)
      WHERE invID=@invoice AND invType=N'مبيعات' AND BranchID=@source
    `);
  if (result.recordset.length !== 1) throw new InvoiceTransferError('الفاتورة غير موجودة في الفرع الحالي', 404);
  return result.recordset[0];
}

/** Validate both branch grants and the tenant location inside the audited transaction. */
export async function assertTransferAccess(tx: Transaction, args: {
  userId: number; tenantId: string; sourceBranchId: number; targetBranchId: number;
}) {
  if (args.sourceBranchId === args.targetBranchId) throw new InvoiceTransferError('اختر فرعاً مختلفاً', 400);
  const result = await new sql.Request(tx)
    .input('user', sql.Int, args.userId).input('tenant', sql.UniqueIdentifier, args.tenantId)
    .input('source', sql.Int, args.sourceBranchId).input('target', sql.Int, args.targetBranchId)
    .query(`
      SELECT COUNT(DISTINCT a.BranchID) AS grants
      FROM dbo.TblUserBranchAccess a
      JOIN dbo.TblBranch b ON b.BranchID=a.BranchID
      JOIN dbo.Location l ON l.LegacyBranchId=a.BranchID AND l.TenantId=@tenant AND l.Status=N'active'
      WHERE a.UserID=@user AND a.BranchID IN (@source,@target)
        AND a.CanOperate=1 AND a.IsActive=1 AND b.IsActive=1
        AND a.ValidFrom<=SYSUTCDATETIME() AND (a.ValidTo IS NULL OR a.ValidTo>SYSUTCDATETIME())
    `);
  if (Number(result.recordset[0]?.grants) !== 2) throw new InvoiceTransferError('لا توجد صلاحية تشغيل للفرعين', 403);
}

export async function transferInvoiceBranch(tx: Transaction, args: {
  invoiceId: number; sourceBranchId: number; targetBranchId: number; targetShiftId: number; userId: number; tenantId: string; actor: ActorContext;
}) {
  await assertTransferAccess(tx, args);
  const old = await readTransferOwnership(tx, args.invoiceId, args.sourceBranchId);
  if (!positiveSqlId(old.BusinessDayID)) throw new InvoiceTransferError('الفاتورة غير مرتبطة بيوم عمل صالح');
  const targetResult = await new sql.Request(tx)
    .input('shift', sql.Int, args.targetShiftId).input('target', sql.Int, args.targetBranchId)
    .query<{ BusinessDayID: number }>(`SELECT BusinessDayID FROM dbo.TblShiftMove WHERE ID=@shift AND BranchID=@target AND Status=1`);
  const targetDayId = targetResult.recordset[0]?.BusinessDayID;
  if (!positiveSqlId(targetDayId)) throw new InvoiceTransferError('الوردية المستقبلة غير متاحة');
  const dayPairs = [
    { branchId: args.sourceBranchId, businessDayId: old.BusinessDayID },
    { branchId: args.targetBranchId, businessDayId: targetDayId },
  ].sort((a,b) => a.businessDayId-b.businessDayId);
  const first = await lockOpenBusinessDay(tx, dayPairs[0]);
  const second = await lockOpenBusinessDay(tx, dayPairs[1]);
  if (first.newDay !== second.newDay) throw new InvoiceTransferError('يجب أن يكون يوم العمل نفسه مفتوحاً في الفرعين');
  if (old.ShiftMoveID != null) await lockShiftSessionForWrite(tx, {
    shiftSessionId: old.ShiftMoveID, branchId: args.sourceBranchId, businessDayId: old.BusinessDayID,
  });
  await lockShiftSessionForWrite(tx, {
    shiftSessionId: args.targetShiftId, branchId: args.targetBranchId, businessDayId: targetDayId,
  });

  await guardDecemberInvoiceMutation(tx, args.invoiceId);
  const request = () => new sql.Request(tx)
    .input('invoice', sql.Int, args.invoiceId)
    .input('source', sql.Int, args.sourceBranchId).input('target', sql.Int, args.targetBranchId)
    .input('oldDay', sql.Int, old.BusinessDayID).input('newDay', sql.Int, targetDayId)
    .input('oldShift', sql.Int, old.ShiftMoveID).input('newShift', sql.Int, args.targetShiftId);

  // Branch-linked stock, bookings, split settlements or returns require their own reconciliation.
  // Refuse rather than silently detach those records. Optional legacy tables are checked via static dynamic SQL.
  const unsafe = await request().query<{ blocked: number }>(`
    DECLARE @blocked bit=0;
    IF EXISTS(SELECT 1 FROM dbo.TblinvServDetail d JOIN dbo.TblPro p ON p.ProID=d.ProID
      LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID WHERE d.invID=@invoice AND d.invType=N'مبيعات'
        AND (LOWER(LTRIM(RTRIM(ISNULL(p.ProType,N'')))) IN (N'pro',N'product') OR LOWER(LTRIM(RTRIM(ISNULL(c.CatType,N''))))=N'pro')) SET @blocked=1;
    IF EXISTS(SELECT 1 FROM dbo.TblinvServPayment WHERE invID=@invoice AND invType=N'مبيعات'
      GROUP BY invID HAVING COUNT(DISTINCT PaymentMethodID)>1) SET @blocked=1;
    IF EXISTS(SELECT 1 FROM dbo.TblCashMove WHERE Notes LIKE N'تسوية فاتورة '+CONVERT(nvarchar(20),@invoice)+N' - %'
      OR Notes LIKE N'إلغاء فاتورة '+CONVERT(nvarchar(20),@invoice)+N' - %') SET @blocked=1;
    IF COL_LENGTH(N'dbo.TblCashMove',N'ReversalOfCashMoveId') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblCashMove c WHERE c.invID=@id AND c.invType=N''مبيعات'' AND
        (ISNULL(c.IsReversed,0)=1 OR c.ReversalOfCashMoveId IS NOT NULL OR EXISTS(SELECT 1 FROM dbo.TblCashMove r WHERE r.ReversalOfCashMoveId=c.ID))) SET @b=1',
        N'@id int,@b bit OUTPUT',@invoice,@blocked OUTPUT;
    IF OBJECT_ID(N'dbo.TblEmpLedgerEntry',N'U') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblEmpLedgerEntry e JOIN dbo.TblCashMove c ON c.ID=e.CashMoveID
        WHERE c.invID=@id AND c.invType=N''مبيعات'') SET @b=1',N'@id int,@b bit OUTPUT',@invoice,@blocked OUTPUT;
    IF OBJECT_ID(N'dbo.TblEmpBranchWorkDayClose',N'U') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblEmpBranchWorkDayClose p JOIN dbo.TblinvServHead h
        ON h.invID=@id AND h.invType=N''مبيعات'' AND p.WorkDate=CAST(h.invDate AS date)
        WHERE p.BranchID IN (@src,@dst) AND p.State=N''CLOSED'') SET @b=1',
        N'@id int,@src int,@dst int,@b bit OUTPUT',@invoice,@source,@target,@blocked OUTPUT;
    IF EXISTS(SELECT 1 FROM dbo.TblinvServHead WHERE invID=@invoice AND invType<>N'مبيعات' AND invType LIKE N'%مبيعات%') SET @blocked=1;
    IF OBJECT_ID(N'dbo.TblInventoryMovement',N'U') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblInventoryMovement WHERE ReferenceType=N''SALE_INVOICE'' AND ReferenceID=N''مبيعات:''+CONVERT(nvarchar(20),@id)) SET @b=1',
        N'@id int,@b bit OUTPUT',@invoice,@blocked OUTPUT;
    IF COL_LENGTH(N'dbo.Bookings',N'ConvertedInvID') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.Bookings WHERE ConvertedInvID=@id) SET @b=1',
        N'@id int,@b bit OUTPUT',@invoice,@blocked OUTPUT;
    IF OBJECT_ID(N'dbo.TblBookingCashierHandoff',N'U') IS NOT NULL
      EXEC sp_executesql N'IF EXISTS(SELECT 1 FROM dbo.TblBookingCashierHandoff WHERE ChargedInvID=@id) SET @b=1',
        N'@id int,@b bit OUTPUT',@invoice,@blocked OUTPUT;
    SELECT CONVERT(int,@blocked) AS blocked;
  `);
  if (unsafe.recordset[0]?.blocked !== 0) throw new InvoiceTransferError('هذه الفاتورة مرتبطة بمخزون أو حجز أو قيد مالي خاص أو يوم مرتبات مغلق وتحتاج مراجعة قبل النقل');

  const employees = await request().query<{ EmpID: number }>(`
    SELECT DISTINCT EmpID FROM dbo.TblinvServDetail
    WHERE invID=@invoice AND invType=N'مبيعات' AND EmpID>0
  `);
  for (const { EmpID } of employees.recordset) {
    if (!await isEmployeeEligibleForBranchBookings({
      empId: EmpID, branchId: args.targetBranchId, operationalDate: old.invDate instanceof Date ? old.invDate.toISOString().slice(0,10) : String(old.invDate).slice(0,10),
      requireCanReceiveBookings: false, transaction: tx,
    })) throw new InvoiceTransferError('أحد موظفي الفاتورة غير معين في الفرع المستقبِل');
  }

  const consistency = await request().query<{ mismatch: number }>(`
    SELECT (
      SELECT COUNT(*) FROM dbo.TblCashMove WHERE invID=@invoice AND invType=N'مبيعات'
        AND (BranchID IS NULL OR BranchID<>@source OR BusinessDayID IS NULL OR BusinessDayID<>@oldDay
          OR ISNULL(ShiftMoveID,-1)<>ISNULL(@oldShift,-1))
    ) + (
      SELECT COUNT(*) FROM dbo.TblinvServPayment WHERE invID=@invoice AND invType=N'مبيعات'
        AND ISNULL(ShiftMoveID,-1)<>ISNULL(@oldShift,-1)
    ) AS mismatch
  `);
  if (consistency.recordset[0]?.mismatch !== 0) throw new InvoiceTransferError('ملكية حركات الفاتورة غير متطابقة');

  const registry = await request().input('tenant', sql.UniqueIdentifier, args.tenantId)
    .input('key', sql.NVarChar(256), defaultSaleIdempotencyKey(args.invoiceId, 'مبيعات'))
    .query<{
      TenantId: string; IdempotencyKey: string; Kind: string; SourceRef: string; ID: number; invID: number; invType: string;
      invDate: string; invTime: string; ClientID: number | null; GrandTolal: number;
      PaymentMethodID: number; inOut: string; Notes: string | null; cashCount: number;
    }>(`
      SELECT r.TenantId,r.IdempotencyKey,r.Kind,r.SourceRef,c.ID,c.invID,c.invType,
        CONVERT(char(10),c.invDate,23) AS invDate,c.invTime,c.ClientID,c.GrandTolal,c.PaymentMethodID,c.inOut,c.Notes,
        (SELECT COUNT(*) FROM dbo.TblCashMove WHERE invID=@invoice AND invType=N'مبيعات') cashCount
      FROM dbo.TreasuryMovementRegistry r WITH (UPDLOCK,HOLDLOCK)
      JOIN dbo.TblCashMove c ON c.ID=r.CashMoveId
      WHERE (c.invID=@invoice AND c.invType=N'مبيعات') OR (r.TenantId=@tenant AND r.IdempotencyKey=@key)
    `);
  const treasury = registry.recordset[0];
  if (registry.recordset.length && (
    registry.recordset.length !== 1 || treasury.TenantId.toLowerCase() !== args.tenantId.toLowerCase()
    || treasury.invID !== args.invoiceId || treasury.invType !== 'مبيعات' || treasury.Kind !== 'sale' || treasury.IdempotencyKey !== defaultSaleIdempotencyKey(args.invoiceId, 'مبيعات')
    || treasury.cashCount !== 1 || treasury.SourceRef !== `pos-sale:${args.invoiceId}`
    || treasury.inOut !== 'in' || Number(treasury.GrandTolal) <= 0 || !positiveSqlId(treasury.PaymentMethodID)
  )) throw new InvoiceTransferError('حركة الخزينة لا تدعم النقل الآمن');

  const result = await request().query(`
    UPDATE dbo.TblinvServHead SET BranchID=@target,BusinessDayID=@newDay,ShiftMoveID=@newShift
      WHERE invID=@invoice AND invType=N'مبيعات' AND BranchID=@source AND BusinessDayID=@oldDay;
    IF @@ROWCOUNT<>1 THROW 50001,N'Invoice ownership changed',1;
    UPDATE dbo.TblinvServPayment SET ShiftMoveID=@newShift WHERE invID=@invoice AND invType=N'مبيعات';
  `);
  if (treasury) {
    const newCash = await replaceSaleCashMove(tx, args.actor, {
      tenantId: args.tenantId, saleInvId: args.invoiceId, invType: 'مبيعات',
      invDate: treasury.invDate, invTime: treasury.invTime, clientId: treasury.ClientID,
      amount: Number(treasury.GrandTolal), inOut: 'in', notes: treasury.Notes ?? '',
      shiftMoveId: args.targetShiftId, paymentMethodId: treasury.PaymentMethodID,
      branchId: args.targetBranchId, businessDayId: targetDayId,
      sourceRef: treasury.SourceRef, idempotencyKey: treasury.IdempotencyKey,
    });
    if (!positiveSqlId(newCash) || newCash === treasury.ID) throw new InvoiceTransferError('تعذر ترحيل حركة الخزينة');
  } else {
    await transferLegacySaleCashMove(tx,{ invoiceId: args.invoiceId, sourceBranchId: args.sourceBranchId,
      sourceDayId: old.BusinessDayID, targetBranchId: args.targetBranchId, targetDayId, targetShiftId: args.targetShiftId });
  }
  const current = await readTransferOwnership(tx, args.invoiceId, args.targetBranchId);
  if (current.BusinessDayID !== targetDayId || current.ShiftMoveID !== args.targetShiftId)
    throw new InvoiceTransferError('تعذر التحقق من ملكية الفاتورة بعد النقل');
  return { ...current, details: employees.recordset, updatedRows: result.rowsAffected };
}

/** Existing edit/delete must re-check the previously authorized ownership under the same invoice lock. */
export async function assertInvoiceOwnershipUnchanged(tx: Transaction, invoiceId: number, expected: {
  branchId: number; businessDayId: number | null; shiftMoveId: number | null;
}) {
  const current = await readTransferOwnership(tx, invoiceId, expected.branchId);
  if (current.BusinessDayID !== expected.businessDayId || current.ShiftMoveID !== expected.shiftMoveId)
    throw new InvoiceTransferError('تم تغيير ملكية الفاتورة؛ حدّث الصفحة وحاول مجدداً');
}
