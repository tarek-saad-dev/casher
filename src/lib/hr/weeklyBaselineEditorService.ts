/** Permanent weekly editor only. Never reads effective daily overrides, or writes payroll/attendance. */
import 'server-only';
import { createHash } from 'node:crypto';
import { getPool, sql } from '@/lib/db';
import type { TenantSqlExecutor } from '@/platform/tenant/tenantContext';
import { SchedulePolicyError } from '@/lib/hr/employeeBranchScheduleSave';
import { ensureEmpBranchWorkScheduleTable } from '@/lib/hr/empBranchWorkSchedule';
import { invalidateEmployeeScheduleCaches } from '@/lib/hr/scheduleAvailabilityInvalidation';
import { getCairoBusinessDate } from '@/lib/businessDate';
import { isLegacyHrPrimaryBranch } from '@/lib/hr/legacyHrBranchPolicy';

const DAYS = ['الأحد','الإثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'];
function fail(code:string,message:string):never { throw new SchedulePolicyError(code,message,409); }
const dateValid = (d:string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d+'T12:00:00Z')) && new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const hm = (v: unknown): string|null => {
  if (v instanceof Date) return v.toISOString().slice(11,16);
  return typeof v==='string' && /^\d\d:\d\d/.test(v) ? v.slice(0,5) : null;
};
const date = (v:unknown) => v instanceof Date ? v.toISOString().slice(0,10) : String(v).slice(0,10);
const validTime = (v:unknown): v is string => typeof v==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const mins = (v:string) => Number(v.slice(0,2))*60+Number(v.slice(3,5));

type Row={scheduleId:string,branchId:number,dayOfWeek:number,startTime:string|null,endTime:string|null,isWorking:boolean,canReceiveBookings:boolean,effectiveFrom:string,effectiveTo:string|null};
type Branch={branchId:number,branchCode:string,branchName:string,isAssigned:boolean,defaultOpenTime:string|null,defaultCloseTime:string|null,isActive:boolean};
type BaselineDay={dayOfWeek:number,dayNameAr:string,globalResult:{branchId:number,startTime:string|null,endTime:string|null,canReceiveBookings:boolean}|null,isGlobalDayOff:boolean,conflict:{code:string}|null};
type Scope={empId:number,tenantId:string,effectiveFrom:string};
type Patch=Scope & {weeklyRevision:unknown,changedDayOfWeeks:unknown,days:unknown,actorUserId?:number|null,reason?:unknown};

export async function readPermanentWeeklyBaseline(scope:Scope, executor?:TenantSqlExecutor) {
  if (!dateValid(scope.effectiveFrom)) fail('INVALID_EFFECTIVE_DATE','تاريخ بدء الجدول غير صالح');
  if (!Number.isSafeInteger(scope.empId)||scope.empId<=0) fail('EMPLOYEE_NOT_FOUND','الموظف غير موجود');
  if (!executor) await ensureEmpBranchWorkScheduleTable();
  const db = executor ?? await getPool();
  const req=()=>db.request().input('emp',sql.Int,scope.empId).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('from',sql.Date,scope.effectiveFrom);
  const emp=await req().query('SELECT EmpID FROM dbo.TblEmp WHERE EmpID=@emp AND TenantId=@tenant');
  if (!emp.recordset.length) fail('EMPLOYEE_NOT_FOUND','الموظف غير موجود');
  const bs=await req().query(`
    SELECT b.BranchID,b.BranchCode,b.BranchName,b.IsActive,
      CONVERT(varchar(5),b.DefaultOpenTime,108) AS DefaultOpenTime,
      CONVERT(varchar(5),b.DefaultCloseTime,108) AS DefaultCloseTime,
      CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.TblEmpBranchAssignment a WHERE a.EmpID=@emp AND a.BranchID=b.BranchID AND a.IsActive=1 AND a.EffectiveFrom<=@from AND (a.EffectiveTo IS NULL OR a.EffectiveTo>=@from)) THEN 1 ELSE 0 END) AS IsAssigned
    FROM dbo.TblBranch b WHERE EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=b.BranchID AND l.TenantId=@tenant)
    ORDER BY b.BranchID`);
  const branches:Branch[]=(bs.recordset as Array<Record<string,unknown>>).map((r)=>({branchId:Number(r.BranchID),branchCode:String(r.BranchCode),branchName:String(r.BranchName),isAssigned:Boolean(r.IsAssigned),isActive:Boolean(r.IsActive),defaultOpenTime:hm(r.DefaultOpenTime),defaultCloseTime:hm(r.DefaultCloseTime)}));
  // Keep future appointments' schedule versions in the revision as well. The visible snapshot
  // selects only exactly the requested effective date and never a different date per weekday.
  const result=await req().query(`
    SELECT s.ScheduleID,s.BranchID,s.DayOfWeek,s.IsWorking,s.StartTime,s.EndTime,s.CanReceiveBookings,s.EffectiveFrom,s.EffectiveTo
    FROM dbo.TblEmpBranchWorkSchedule s
    WHERE s.EmpID=@emp AND s.IsActive=1 AND (s.EffectiveTo IS NULL OR s.EffectiveTo>=@from)
      AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=s.BranchID AND l.TenantId=@tenant)
    ORDER BY s.DayOfWeek,s.BranchID,s.EffectiveFrom DESC,s.ScheduleID DESC`);
  const rows:Row[]=(result.recordset as Array<Record<string,unknown>>).map(r=>({scheduleId:String(r.ScheduleID),branchId:Number(r.BranchID),dayOfWeek:Number(r.DayOfWeek),isWorking:Boolean(r.IsWorking),startTime:hm(r.StartTime),endTime:hm(r.EndTime),canReceiveBookings:Boolean(r.CanReceiveBookings),effectiveFrom:date(r.EffectiveFrom),effectiveTo:r.EffectiveTo==null?null:date(r.EffectiveTo)}));
  const seen=new Set<string>();
  const current=rows.filter(r=>r.effectiveFrom<=scope.effectiveFrom && (!r.effectiveTo||r.effectiveTo>=scope.effectiveFrom)).filter(r=>{const k=r.dayOfWeek+':'+r.branchId;if(seen.has(k))return false;seen.add(k);return true;});
  // Only legacy primary branch may fall back, and use the raw weekly data, not a booking resolver
  // that includes temporary transfers, freelance unlocks or absences.
  const primary=branches.find(b=>b.isAssigned&&isLegacyHrPrimaryBranch(b.branchCode));
  const legacy:Row[]=[];
  if(primary && (await req().query("SELECT OBJECT_ID(N'dbo.TblEmpWorkSchedule',N'U') AS TableId")).recordset[0]?.TableId!=null){
    const old=await req().query(`
      SELECT w.DayOfWeek,w.IsWorkingDay,w.StartTime,w.EndTime
      FROM dbo.TblEmpWorkSchedule w
      INNER JOIN dbo.TblEmp e ON e.EmpID=w.EmpID AND e.TenantId=@tenant WHERE w.EmpID=@emp ORDER BY w.DayOfWeek`);
    for(const r of old.recordset as Array<Record<string,unknown>>) legacy.push({scheduleId:'legacy:'+String(r.DayOfWeek),branchId:primary.branchId,dayOfWeek:Number(r.DayOfWeek),isWorking:Boolean(r.IsWorkingDay),startTime:hm(r.StartTime),endTime:hm(r.EndTime),canReceiveBookings:true,effectiveFrom:'1900-01-01',effectiveTo:null});
  }
  const weeklyDays:BaselineDay[]=DAYS.map((dayNameAr,dayOfWeek)=>{
    const all=current.filter(r=>r.dayOfWeek===dayOfWeek);
    const selected=all.filter(r=>r.isWorking);
    if(!all.length) selected.push(...legacy.filter(r=>r.dayOfWeek===dayOfWeek&&r.isWorking));
    const first=selected[0];
    return {dayOfWeek,dayNameAr,globalResult:first?{branchId:first.branchId,startTime:first.startTime,endTime:first.endTime,canReceiveBookings:first.canReceiveBookings}:null,isGlobalDayOff:!first,conflict:selected.length>1?{code:'EMPLOYEE_MULTI_BRANCH_SAME_WORKDAY_NOT_ALLOWED'}:null};
  });
  const weeklyRevision=createHash('sha256').update(JSON.stringify({scope,branches,rows,legacy})).digest('hex');
  return {weeklyDays,weeklyEffectiveFrom:scope.effectiveFrom,weeklyRevision,branches,rows,current,legacy};
}

type Planned={dayOfWeek:number,status:'working'|'off',branchId:number|null,startTime:string|null,endTime:string|null,canReceiveBookings:boolean};
async function preparePatch(input:Patch, db:TenantSqlExecutor) {
  if (!dateValid(input.effectiveFrom) || input.effectiveFrom<getCairoBusinessDate()) fail('INVALID_EFFECTIVE_DATE','لا يمكن تعديل جدول دائم بأثر رجعي');
  const baseline=await readPermanentWeeklyBaseline({empId:input.empId,tenantId:input.tenantId,effectiveFrom:input.effectiveFrom},db);
  if (input.weeklyRevision!==baseline.weeklyRevision) fail('STALE_WEEKLY_BASELINE','تم تغيير الجدول أو بيانات الفرع. حدّث الصفحة قبل الحفظ.');
  if (!Array.isArray(input.changedDayOfWeeks)||!input.changedDayOfWeeks.length||!input.changedDayOfWeeks.every(x=>Number.isInteger(x)&&x>=0&&x<=6)||new Set(input.changedDayOfWeeks).size!==input.changedDayOfWeeks.length||!Array.isArray(input.days)||input.days.length!==7) {
    return fail('INVALID_WEEKLY_PATCH','حدد أيام التغيير صراحة.');
  }
  const changed=input.changedDayOfWeeks as number[];
  const days=input.days as Array<Record<string,unknown>>;
  if (new Set(days.map(d=>d.dayOfWeek)).size!==7||days.some(d=>!Number.isInteger(d.dayOfWeek)||Number(d.dayOfWeek)<0||Number(d.dayOfWeek)>6)) fail('INVALID_WEEKLY_PATCH','الجدول غير صالح.');
  const planned:Planned[]=[];
  for(const dow of changed){
    const d=days.find(d=>d.dayOfWeek===dow)!;
    // Future versions are deliberate. Fail closed rather than shortening/overwriting a
    // different version, including a future version on another branch.
    if(baseline.rows.some(r=>r.dayOfWeek===dow&&r.effectiveFrom>input.effectiveFrom)) fail('FUTURE_WEEKLY_VERSION_EXISTS','يوجد إصدار مستقبلي لهذا اليوم. افتح الجدول بتاريخه قبل التعديل.');
    if(d.status==='off'){
      planned.push({dayOfWeek:dow,status:'off',branchId:null,startTime:null,endTime:null,canReceiveBookings:false});
      continue;
    }
    if(d.status!=='working'||typeof d.branchId!=='number'||typeof d.canReceiveBookings!=='boolean') fail('INVALID_WEEKLY_PATCH','بيانات اليوم غير صالحة.');
    const branch=baseline.branches.find(b=>b.branchId===d.branchId);
    if(!branch?.isActive||!branch.isAssigned) fail('BRANCH_ASSIGNMENT_REQUIRED','يجب أن يكون الموظف معيّناً بالفعل لهذا الفرع. لا يتم إنشاء تعيين أو خطة راتب من محرر الجدول.');
    const s=d.useBranchHours===true?branch.defaultOpenTime:d.startTime;
    const e=d.useBranchHours===true?branch.defaultCloseTime:d.endTime;
    if(!validTime(s)||!validTime(e)||s===e) fail('INVALID_WEEKLY_HOURS','من/إلى يجب أن يكونا ساعتين مختلفتين وصالحتين.');
    planned.push({dayOfWeek:dow,status:'working',branchId:branch.branchId,startTime:s,endTime:e,canReceiveBookings:d.canReceiveBookings});
  }
  const bookings=await db.request().input('emp',sql.Int,input.empId).input('tenant',sql.UniqueIdentifier,input.tenantId).input('from',sql.Date,input.effectiveFrom).query(`
    SELECT b.BookingID,b.BookingCode,COALESCE(b.PublicWorkDate,b.BookingDate) AS WorkDate,
      CONVERT(varchar(5),b.StartTime,108) AS StartTime,CONVERT(varchar(5),b.EndTime,108) AS EndTime,b.BranchID,b.PublicDayOffset,
      c.Name AS ClientName
    FROM dbo.Bookings b LEFT JOIN dbo.TblClient c ON c.ClientID=b.ClientID
    WHERE b.AssignedEmpID=@emp AND COALESCE(b.PublicWorkDate,b.BookingDate)>=@from
      AND b.Status NOT IN(N'cancelled',N'completed',N'converted',N'no_show')
      AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=b.BranchID AND l.TenantId=@tenant)`);
  const affectedBookings=(bookings.recordset as Array<Record<string,unknown>>).filter(r=>{
    const dow=new Date(date(r.WorkDate)+'T12:00:00Z').getUTCDay();
    const plan=planned.find(p=>p.dayOfWeek===dow);if(!plan)return false;
    if(plan.status==='off'||!plan.canReceiveBookings||plan.branchId!==Number(r.BranchID)||!plan.startTime||!plan.endTime)return true;
    const a=hm(r.StartTime),z=hm(r.EndTime);if(!a||!z)return true;
    const pStart=mins(plan.startTime), pEnd=mins(plan.endTime)+(mins(plan.endTime)<pStart?1440:0);
    const start=mins(a)+(Number(r.PublicDayOffset)===1?1440:0);
    const end=mins(z)+(Number(r.PublicDayOffset)===1?1440:0)+(mins(z)<=mins(a)?1440:0);
    return start<pStart||end>pEnd;
  }).map(r=>({bookingId:Number(r.BookingID),bookingCode:r.BookingCode??null,bookingDate:date(r.WorkDate),startTime:hm(r.StartTime),branchId:Number(r.BranchID),clientName:r.ClientName??null}));
  const blockers=affectedBookings.length?[{code:'SCHEDULE_AFFECTS_EXISTING_BOOKINGS',message:'توجد حجوزات متأثرة. عدّلها أو انقلها يدوياً قبل حفظ الجدول.'}]:[];
  if((await db.request().query("SELECT OBJECT_ID(N'dbo.TblBookingHold',N'U') AS TableId")).recordset[0]?.TableId!=null){
    const holds=await db.request().input('emp',sql.Int,input.empId).input('tenant',sql.UniqueIdentifier,input.tenantId).input('from',sql.Date,input.effectiveFrom).query(`SELECT h.BusinessDate FROM dbo.TblBookingHold h WHERE h.EmpID=@emp AND h.Status=N'active' AND h.ExpiresAt>SYSUTCDATETIME() AND h.BusinessDate>=@from AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=h.BranchID AND l.TenantId=@tenant)`);
    if(holds.recordset.some(r=>changed.includes(new Date(date(r.BusinessDate)+'T12:00:00Z').getUTCDay()))) blockers.push({code:'SCHEDULE_AFFECTS_ACTIVE_HOLDS',message:'يوجد حجز مؤقت قيد التأكيد. أعد المحاولة بعد انتهائه.'});
  }
  const preview={canSave:!blockers.length,blockers,warnings:[],summary:planned,affectedBookings,overlappingTransfers:[]};
  return {baseline,planned,preview};
}

export async function previewEmployeeGlobalWeeklySchedulePatch(input:Patch) {
  await ensureEmpBranchWorkScheduleTable();
  return (await preparePatch(input,await getPool())).preview;
}

/** New editor path: one SERIALIZABLE transaction, exact changed days only. No financial provision. */
export async function saveEmployeeGlobalWeeklySchedulePatch(input:Patch) {
  await ensureEmpBranchWorkScheduleTable();
  const db=await getPool();
  const tx=new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  let touched:number[]=[];
  try{
    // Serialize edits for the same employee and verify the signed tenant in the same tx.
    const employee=await tx.request().input('emp',sql.Int,input.empId).input('tenant',sql.UniqueIdentifier,input.tenantId).query('SELECT EmpID FROM dbo.TblEmp WITH (UPDLOCK,HOLDLOCK) WHERE EmpID=@emp AND TenantId=@tenant');
    if(!employee.recordset.length)fail('EMPLOYEE_NOT_FOUND','الموظف غير موجود');
    const {baseline,planned,preview}=await preparePatch(input,tx);
    if (!preview.canSave) throw new SchedulePolicyError(preview.blockers[0].code,preview.blockers[0].message,409,{blockers:preview.blockers,affectedBookings:preview.affectedBookings});
    const affected=new Set<number>();
    for(const p of planned){
      const branches=new Set(baseline.current.filter(r=>r.dayOfWeek===p.dayOfWeek&&r.isWorking).map(r=>r.branchId));
      const previous=baseline.weeklyDays[p.dayOfWeek]?.globalResult;
      if(previous) branches.add(previous.branchId);
      if(p.branchId) branches.add(p.branchId);
      for(const branchId of branches){
        const isWorking=p.status==='working'&&p.branchId===branchId;
        await tx.request().input('emp',sql.Int,input.empId).input('branch',sql.Int,branchId).input('dow',sql.TinyInt,p.dayOfWeek).input('from',sql.Date,input.effectiveFrom)
          .input('working',sql.Bit,isWorking).input('start',sql.VarChar(8),isWorking?p.startTime:null).input('end',sql.VarChar(8),isWorking?p.endTime:null)
          .input('book',sql.Bit,isWorking&&p.canReceiveBookings).input('actor',sql.Int,input.actorUserId??null).input('note',sql.NVarChar(250),('weekly-editor-explicit-patch: '+(typeof input.reason==='string'?input.reason.trim(): '')).slice(0,250)).query(`
          UPDATE dbo.TblEmpBranchWorkSchedule SET EffectiveTo=DATEADD(day,-1,@from),UpdatedAt=SYSUTCDATETIME()
          WHERE EmpID=@emp AND BranchID=@branch AND DayOfWeek=@dow AND IsActive=1 AND EffectiveFrom<@from AND (EffectiveTo IS NULL OR EffectiveTo>=@from);
          UPDATE dbo.TblEmpBranchWorkSchedule SET IsActive=0,UpdatedAt=SYSUTCDATETIME()
          WHERE EmpID=@emp AND BranchID=@branch AND DayOfWeek=@dow AND IsActive=1 AND EffectiveFrom=@from;
          INSERT INTO dbo.TblEmpBranchWorkSchedule(EmpID,BranchID,DayOfWeek,IsWorking,StartTime,EndTime,EffectiveFrom,EffectiveTo,IsActive,CanReceiveBookings,Notes,CreatedByUserID)
          VALUES(@emp,@branch,@dow,@working,CAST(@start AS time),CAST(@end AS time),@from,NULL,1,@book,@note,@actor)`);
        affected.add(branchId);
      }
    }
    await tx.commit();
    touched=[...affected];
    try{invalidateEmployeeScheduleCaches({empId:input.empId,workDate:input.effectiveFrom,branchIds:touched});}catch{/* committed; cache invalidation is best-effort */}
    for(const branchId of touched) void import('@/lib/booking/cache/hotCacheInvalidateBestEffort').then(m=>m.notifyHotWeeklyBaseline({employeeId:input.empId,branchId,reason:'weekly_editor_explicit_patch'})).catch(()=>undefined);
    return {savedBranches:touched.length,preview};
  }catch(err){try{await tx.rollback();}catch{}throw err;}
}
