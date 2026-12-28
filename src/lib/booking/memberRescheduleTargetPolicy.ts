/** Strict target policy proof for same-branch, same-barber member moves. */
import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { isPubliclyDiscoverable, isBranchLifecycleStatus } from '@/lib/branch/lifecycle';
import { isBarberJob, isEmployeeActive } from '@/lib/booking/publicBookingBarberPolicy';
import { isEmployeeHiddenFromPublicBooking } from '@/lib/hr/testEmployeePolicy';
import { evaluateServiceEligibility, type PublicBookingServiceRow } from '@/lib/booking/publicBookingServicePolicy';
import { validateEmployeeSupportsServices } from '@/lib/employeeServiceEligibility';
import { isBusinessDateString, isHhmm, shiftBusinessDate } from '@/lib/booking/domain/BusinessDate';
import { getCairoBusinessDate } from '@/lib/businessDate';
import type { admitMemberRescheduleSource } from './memberRescheduleAdmission';

type Source=Awaited<ReturnType<typeof admitMemberRescheduleSource>>;
const deny=()=>Error('TARGET_POLICY_UNPROVEN');
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;

export async function proveMemberRescheduleTargetPolicy(tx:Transaction, source:Source, workDate:string,time:string,nowMs:number) {
  if(!isBusinessDateString(workDate)||!isHhmm(time)||!positive(nowMs))throw deny();
  const branch=await tx.request().input('branch',sql.Int,source.booking.branchId).query<{
    LifecycleStatus:string;IsActive:boolean;PublicBookingEnabled:boolean;BookingEnabled:boolean;
    Timezone:string; MinNoticeMinutes:number;MaxBookingDaysAhead:number;SlotIntervalMinutes:number;
  }>(`
    SELECT TOP (2) b.LifecycleStatus,b.IsActive,b.PublicBookingEnabled,
      q.BookingEnabled,q.Timezone,q.MinNoticeMinutes,q.MaxBookingDaysAhead,q.SlotIntervalMinutes
    FROM dbo.TblBranch b WITH(HOLDLOCK)
    INNER JOIN dbo.QueueBookingSettings q WITH(HOLDLOCK) ON q.BranchID=b.BranchID
    WHERE b.BranchID=@branch
  `);
  if(branch.recordset.length!==1)throw deny();
  const b=branch.recordset[0];
  if(!isBranchLifecycleStatus(b.LifecycleStatus)|| !isPubliclyDiscoverable({lifecycleStatus:b.LifecycleStatus,isActive:b.IsActive===true,publicBookingEnabled:b.PublicBookingEnabled===true})||
     b.BookingEnabled!==true||b.Timezone!=='Africa/Cairo'||!Number.isSafeInteger(b.MinNoticeMinutes)||b.MinNoticeMinutes<0||
     !positive(b.MaxBookingDaysAhead)||b.MaxBookingDaysAhead>365||!positive(b.SlotIntervalMinutes)||b.SlotIntervalMinutes>60)throw deny();
  const today=getCairoBusinessDate(new Date(nowMs));
  const minute=Number(time.slice(0,2))*60+Number(time.slice(3));
  if(workDate<today||workDate>shiftBusinessDate(today,b.MaxBookingDaysAhead)||minute%b.SlotIntervalMinutes!==0)throw deny();
  const employee=await tx.request().input('tenant',sql.UniqueIdentifier,source.owner.tenantId)
    .input('employee',sql.Int,source.booking.employeeId).input('branch',sql.Int,source.booking.branchId)
    .input('day',sql.Date,workDate).query<{EmpName:string;Job:string;isActive:boolean;CanReceiveBookings:boolean;IsActiveAssign:boolean}>(`
      SELECT TOP(2) e.EmpName,e.Job,e.isActive,a.CanReceiveBookings,a.IsActive AS IsActiveAssign
      FROM dbo.TblEmp e WITH(HOLDLOCK)
      JOIN dbo.TblEmpBranchAssignment a WITH(HOLDLOCK) ON a.EmpID=e.EmpID
      WHERE e.TenantId=@tenant AND e.EmpID=@employee AND a.BranchID=@branch
      AND a.EffectiveFrom<=@day AND (a.EffectiveTo IS NULL OR a.EffectiveTo>=@day)
      AND a.IsActive=1
    `);
  if(employee.recordset.length!==1)throw deny();
  const e=employee.recordset[0];
  if(!isEmployeeActive(e.isActive)||!isBarberJob(e.Job)||isEmployeeHiddenFromPublicBooking(e.EmpName)||
      e.CanReceiveBookings!==true||e.IsActiveAssign!==true)throw deny();
  for(const line of source.serviceRows){
    const r=await tx.request().input('tenant',sql.UniqueIdentifier,source.owner.tenantId).input('id',sql.Int,line.serviceId)
      .query<PublicBookingServiceRow>(`
      SELECT TOP(2) p.ProID,p.ProName,p.ProNameAr,p.SPrice1,p.DurationMinutes,p.isDeleted,p.ProType,p.CatID,c.CatName,c.CatType
      FROM dbo.TblPro p WITH(HOLDLOCK) LEFT JOIN dbo.TblCat c WITH(HOLDLOCK) ON c.CatID=p.CatID AND c.TenantId=p.TenantId
      WHERE p.ProID=@id AND p.TenantId=@tenant`);
    if(r.recordset.length!==1)throw deny();
    const eligible=evaluateServiceEligibility(r.recordset[0]);
    if(!eligible.eligible||eligible.price!==line.price||eligible.durationMinutes!==line.durationMinutes)throw deny();
  }
  const support=await validateEmployeeSupportsServices({employeeId:source.booking.employeeId,serviceIds:source.serviceRows.map(r=>r.serviceId),transaction:tx});
  if(!support.valid)throw deny();
  return {minimumNoticeMinutes:b.MinNoticeMinutes};
}
