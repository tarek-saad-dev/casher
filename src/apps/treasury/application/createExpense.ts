import 'server-only';
import type { Transaction } from 'mssql';
import type { ExpectedCurrentFinancialWrite } from '@/shared/operational-calendar/public/ports';
import { authorizeEmployeeWithdrawalPurpose,type EmployeeWithdrawalPurpose } from '@/lib/services/productTargetWithdrawalPurpose';
import { sql } from '@/lib/db';
import { assertEmployeeExpenseCategoryAllowed } from '@/lib/hr/employeeExpensePolicy';
import type { TreasuryWritePorts } from '@/lib/treasuryComposition';
import { findRegistryByKey } from '../internal/idempotencyStore';

export type CreateExpenseInput = {
  locationId: number;
  amount: number;
  categoryId: number;
  paymentMethodId: number;
  notes?: string | null;
  idempotencyKey: string;
  sourceRef?: string;
  invTime?: string | null;
  /** Server-authorized exact employee context; never a raw public payload. */
  employeePurpose?:{employeeId:number;branchId:number;actorUserId:number;purpose:EmployeeWithdrawalPurpose};
  expectedCurrent?:ExpectedCurrentFinancialWrite;
  historical?: {
    businessDayId: number;
    businessDate: string;
    shiftInstanceId: number | null;
  };
};

export type CreateExpenseResult = {
  cashMoveId: number;
  idempotentReplay: boolean;
};

export async function createExpenseThroughTreasury(
  tx: Transaction,
  ports: TreasuryWritePorts,
  input: CreateExpenseInput,
): Promise<CreateExpenseResult> {
  const prior = await findRegistryByKey(tx, ports.tenantId, input.idempotencyKey);

  let businessDayId: number;
  let businessDate: string | undefined;
  let shiftInstanceId: number | null;

  if (input.historical) {
    businessDayId = input.historical.businessDayId;
    businessDate = input.historical.businessDate;
    shiftInstanceId = input.historical.shiftInstanceId;
  } else {
    const ctx = await ports.calendar.resolveFinancialWriteContext(tx, ports.actor, {
      locationId: input.locationId,expectedCurrent:input.expectedCurrent,
    });
    if(ctx.locationId!==input.locationId||ctx.tenantId?.toLowerCase()!==ports.tenantId.toLowerCase()||input.expectedCurrent&&(ctx.businessDayId!==input.expectedCurrent.businessDayId||ctx.businessDate!==input.expectedCurrent.businessDate||ctx.shiftInstanceId!==input.expectedCurrent.shiftInstanceId))
      throw Object.assign(new Error('الفرع أو اليوم أو الوردية تغيّروا؛ حدّث الصفحة قبل التسجيل.'),{statusCode:409});
    if (ctx.scope !== 'SHIFT' || ctx.shiftInstanceId == null) {
      throw new Error('لا يوجد وردية مفتوحة لهذا المستخدم — لا يمكن تسجيل مصروف');
    }
    businessDayId = ctx.businessDayId;
    businessDate = ctx.businessDate;
    shiftInstanceId = ctx.shiftInstanceId;
  }

  const catRes = await new sql.Request(tx)
    .input('expINID', sql.Int, input.categoryId)
    .input('tenantId', sql.UniqueIdentifier, ports.tenantId)
    .query(`
      SELECT ExpINID FROM dbo.TblExpINCat
      WHERE ExpINID = @expINID AND TenantId = @tenantId AND ExpINType = N'مصروفات'
    `);
  if (catRes.recordset.length === 0) {
    throw new Error('فئة المصروف غير صالحة');
  }

  const pmRes = await new sql.Request(tx)
    .input('pmId', sql.Int, input.paymentMethodId)
    .input('tenantId', sql.UniqueIdentifier, ports.tenantId)
    .query(`SELECT 1 FROM dbo.TblPaymentMethods WHERE PaymentID = @pmId AND TenantId = @tenantId`);
  if (pmRes.recordset.length === 0) {
    throw new Error('طريقة الدفع غير موجودة');
  }

  if(!prior) await assertEmployeeExpenseCategoryAllowed(tx,ports.tenantId,input.categoryId,input.employeePurpose?.employeeId);

  if(input.employeePurpose&&!prior){
    const p=input.employeePurpose;
    if(p.branchId!==input.locationId||String(p.actorUserId)!==ports.actor.actorId||!businessDate) throw Object.assign(new Error('Invalid signed product withdrawal branch/date'),{statusCode:409});
    await authorizeEmployeeWithdrawalPurpose(tx,{tenantId:ports.tenantId,branchId:p.branchId,actorUserId:p.actorUserId},p.employeeId,businessDate.slice(0,7),Math.round(input.amount*100),p.purpose);
  }
  const sourceRef = input.sourceRef ?? `expense:${input.idempotencyKey}`;
  const cashMoveId = await ports.moneyMovement.post(tx, ports.actor, {
    tenantId: ports.tenantId,
    locationId: input.locationId,
    businessDayId,
    businessDate,
    shiftInstanceId,
    amount: input.amount,
    direction: 'out',
    reason: 'expense',
    invType: 'expense',
    sourceRef,
    paymentMethodId: input.paymentMethodId,
    categoryId: input.categoryId,
    notes: input.notes,
    invTime: input.invTime,
    idempotencyKey: input.idempotencyKey,
  });

  // Product target is part of the employee's one balance (owner 2026-12-30):
  // an advance is deducted from that balance with no purpose choice.
  return {
    cashMoveId,
    idempotentReplay: prior != null && prior.CashMoveId === cashMoveId,
  };
}
