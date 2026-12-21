import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';

/** Legacy-only movement without a registry entry; caller holds invoice/day/shift locks. */
export async function transferLegacySaleCashMove(tx: Transaction, args: {
  invoiceId: number; sourceBranchId: number; sourceDayId: number;
  targetBranchId: number; targetDayId: number; targetShiftId: number; targetDate: string;
}) {
  await new sql.Request(tx)
    .input('invoice', sql.Int, args.invoiceId)
    .input('source', sql.Int, args.sourceBranchId)
    .input('oldDay', sql.Int, args.sourceDayId)
    .input('target', sql.Int, args.targetBranchId)
    .input('newDay', sql.Int, args.targetDayId)
    .input('newShift', sql.Int, args.targetShiftId).input('targetDate',sql.Date,args.targetDate)
    .query(`
      UPDATE dbo.TblCashMove SET BranchID=@target,BusinessDayID=@newDay,ShiftMoveID=@newShift,invDate=@targetDate
      WHERE invID=@invoice AND invType=N'مبيعات' AND BranchID=@source AND BusinessDayID=@oldDay
    `);
}
