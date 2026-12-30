import 'server-only';
import { sql } from '@/lib/db';
import type { ActorContext } from '@/platform/public';
import { BranchDomainError } from '@/lib/branch/types';
import { validateUserBranchAccess } from '@/lib/branch/access';
import { getBranchById } from '@/lib/branch/repository';
import {
  lockCurrentOpenBusinessDay,
  lockOperationalWrite,
} from '@/modules/operations/infra/businessDayLock';
import type { FinancialWriteContext,ExpectedCurrentFinancialWrite } from '../public/ports';
import { getUserOpenShiftInTransaction } from './transactionReads';

function assertStaffActor(actor: ActorContext): number {
  if (actor.actorType !== 'staff') {
    throw new BranchDomainError(
      'OPERATION_NOT_ALLOWED',
      'Operational Calendar requires a staff actor',
      403,
    );
  }
  const userId = Number(actor.actorId);
  if (!Number.isFinite(userId) || userId <= 0) {
    throw new BranchDomainError(
      'USER_NOT_FOUND',
      'Operational Calendar requires staff actorId',
      401,
    );
  }
  return userId;
}

function assertTenant(actor: ActorContext, tenantId: string): void {
  if (!actor.tenantId || actor.tenantId !== tenantId) {
    throw new BranchDomainError(
      'TENANT_MISMATCH',
      'Tenant context mismatch',
      403,
    );
  }
}

/**
 * Transactionally resolve financial write scope for a staff actor.
 * Discovers an open shift without locking it, then locks TblNewDay before
 * TblShiftMove on the supplied transaction.
 */
export async function resolveFinancialWriteContextInTransaction(
  tx: sql.Transaction,
  tenantId: string,
  actor: ActorContext,
  input: { locationId: number;expectedCurrent?:ExpectedCurrentFinancialWrite },
): Promise<FinancialWriteContext> {
  assertTenant(actor, tenantId);
  const userId = assertStaffActor(actor);

  const scopeChanged=()=>new BranchDomainError('OPERATION_NOT_ALLOWED','الفرع أو اليوم أو الوردية تغيّروا؛ حدّث الصفحة قبل التسجيل.',409);
  const owned=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('branch',sql.Int,input.locationId).input('user',sql.Int,userId).query(`
    SELECT (SELECT COUNT_BIG(*) FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch) AS LocationCount,
      (SELECT COUNT_BIG(*) FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch AND TenantId=@tenant AND Status=N'active') AS OwnedCount,
      (SELECT COUNT_BIG(*) FROM dbo.TenantMembership WITH(HOLDLOCK) WHERE TenantId=@tenant AND LegacyUserId=@user) AS MemberCount;`);
  if(Number(owned.recordset[0]?.LocationCount)!==1||Number(owned.recordset[0]?.OwnedCount)!==1||Number(owned.recordset[0]?.MemberCount)!==1)throw scopeChanged();
  const access=await validateUserBranchAccess(userId,input.locationId,undefined,tx);
  if(!access.canOperate)throw new BranchDomainError('OPERATION_NOT_ALLOWED','غير مصرح — لا تملك صلاحية تشغيل هذا الفرع',403);
  if(input.expectedCurrent){
    const expected=input.expectedCurrent;
    let locked:Awaited<ReturnType<typeof lockOperationalWrite>>;
    try {locked=await lockOperationalWrite(tx,{branchId:input.locationId,businessDayId:expected.businessDayId,shiftSessionId:expected.shiftInstanceId,requireShift:true});}
    catch(error){if(error instanceof BranchDomainError)throw scopeChanged();throw error;}
    if(!locked.shift||locked.shift.id!==expected.shiftInstanceId||locked.shift.userId!==userId||locked.day.id!==expected.businessDayId||locked.day.newDay!==expected.businessDate)throw scopeChanged();
    const exact=await new sql.Request(tx).input('user',sql.Int,userId).input('shift',sql.Int,expected.shiftInstanceId).query(`
      SELECT COUNT_BIG(*) AS ActiveCount,SUM(CASE WHEN ID=@shift THEN CONVERT(bigint,1) ELSE CONVERT(bigint,0) END) AS MatchingCount
      FROM dbo.TblShiftMove WITH(HOLDLOCK) WHERE UserID=@user AND Status=1;`);
    if(Number(exact.recordset[0]?.ActiveCount)!==1||Number(exact.recordset[0]?.MatchingCount)!==1)throw scopeChanged();
    return {tenantId,locationId:input.locationId,businessDayId:locked.day.id,businessDate:locked.day.newDay,shiftInstanceId:locked.shift.id,scope:'SHIFT'};
  }
  const openShift = await getUserOpenShiftInTransaction(tx, userId);

  if (openShift?.status) {
    if(openShift.branchId!==input.locationId)throw scopeChanged();
    const branch = await getBranchById(openShift.branchId,tx);
    if (!branch || !branch.isActive) {
      throw new BranchDomainError('BRANCH_NOT_FOUND', 'الفرع غير موجود', 403);
    }


    const locked = await lockOperationalWrite(tx, {
      branchId: openShift.branchId,
      businessDayId: openShift.businessDayId,
      shiftSessionId: openShift.id,
      requireShift: true,
    });

    if(!locked.shift||locked.shift.userId!==userId)throw scopeChanged();
    return {
      tenantId,
      locationId: openShift.branchId,
      businessDayId: locked.day.id,
      businessDate: locked.day.newDay,
      shiftInstanceId: locked.shift?.id ?? openShift.id,
      scope: 'SHIFT',
    };
  }

  const branch = await getBranchById(input.locationId,tx);
  if (!branch || !branch.isActive) {
    throw new BranchDomainError('BRANCH_NOT_FOUND', 'الفرع غير موجود', 403);
  }

  const day = await lockCurrentOpenBusinessDay(tx, { branchId: input.locationId });

  return {
    tenantId,
    locationId: input.locationId,
    businessDayId: day.id,
    businessDate: day.newDay,
    shiftInstanceId: null,
    scope: 'DAY',
  };
}
