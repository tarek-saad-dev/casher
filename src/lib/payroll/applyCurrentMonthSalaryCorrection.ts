import 'server-only';
import { sql } from '@/lib/db';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { buildMonthlySalaryNote, buildMonthlySalaryRefType } from '@/lib/services/employeeLedgerMonthlySalaryService';
import { planCurrentMonthSalaryCorrection, type MonthlyPlan, type SalaryBranch } from './currentMonthSalaryCorrection';

const date = (value: unknown) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);

/** Caller owns a serializable transaction and has locked/authorized the employee and assignments. */
export async function applyCurrentMonthSalaryCorrection(args: {
  tx: sql.Transaction; empId: number; userId: number; today: string; effectiveFrom: string;
  scope: 'global' | 'branch_monthly'; branches: SalaryBranch[]; allowedBranchIds: ReadonlySet<number>;
  expectedBranches: {branchId:number; monthlySalary:number}[];
}) {
  if (!isEmployeeLedgerDualWriteEnabled()) throw new Error('ترحيل الرواتب الشهرية غير مفعّل');
  const req = () => new sql.Request(args.tx).input('emp', sql.Int, args.empId);
  const month = args.effectiveFrom.slice(0, 7);
  const raw = await req().query(`
    SELECT PlanID, BranchID, PayType, HourlyRate, DailyRate, MonthlySalary,
           EffectiveFrom, EffectiveTo, IsActive, SourceNotes
    FROM dbo.TblEmpBranchPayrollPlan WITH (UPDLOCK,HOLDLOCK)
    WHERE EmpID=@emp ORDER BY BranchID, EffectiveFrom
  `);
  const plans: MonthlyPlan[] = raw.recordset.filter(p => Boolean(p.IsActive)).map(p => ({
    planId: Number(p.PlanID), branchId: Number(p.BranchID), payType: String(p.PayType),
    monthlySalary: p.MonthlySalary == null ? null : Number(p.MonthlySalary),
    effectiveFrom: date(p.EffectiveFrom), effectiveTo: p.EffectiveTo == null ? null : date(p.EffectiveTo),
  }));
  const change = planCurrentMonthSalaryCorrection(args.today,args.effectiveFrom,plans,args.branches);
  const impacted = plans.filter(p => p.effectiveFrom <= change.last && (!p.effectiveTo || p.effectiveTo >= args.effectiveFrom));
  if ([...impacted.map(p=>p.branchId),...change.replacement.map(p=>p.branchId)].some(id=>!args.allowedBranchIds.has(id))) {
    throw new Error('أحد فروع المرتب خارج نطاق النشاط');
  }
  if (args.scope === 'global' && (impacted.length !== 1 || change.replacement.length !== 1 ||
      impacted[0].branchId !== change.replacement[0].branchId)) {
    throw new Error('المرتب العام يحتاج اتفاقية واحدة في نفس الفرع الرئيسي');
  }
  const canonical = (rows: {branchId:number; monthlySalary:number|null}[]) =>
    JSON.stringify(rows.map(p=>[p.branchId,p.monthlySalary]).sort((a,b)=>Number(a[0])-Number(b[0])));
  // A second administrator may have edited the month since the form was opened.
  if (!change.unchanged && canonical(impacted) !== canonical(args.expectedBranches)) {
    throw new Error('تغير راتب الشهر بعد فتح النموذج؛ أعد فتحه وراجع الأرقام');
  }
  // Respect the existing payroll month lock when this legacy payroll table is installed.
  const lock = await req().input('year',sql.Int,Number(month.slice(0,4))).input('monthNo',sql.Int,Number(month.slice(5,7)))
    .query(`
      DECLARE @locked bit=0;
      IF OBJECT_ID(N'dbo.TblPayrollMonth',N'U') IS NOT NULL
        EXEC sp_executesql N'SELECT @locked=CASE WHEN EXISTS(SELECT 1 FROM dbo.TblPayrollMonth WITH (UPDLOCK,HOLDLOCK)
          WHERE [Year]=@y AND [Month]=@m AND ISNULL([Status],N'''')<>N''open'') THEN 1 ELSE 0 END',
          N'@y int,@m int,@locked bit OUTPUT',@year,@monthNo,@locked OUTPUT;
      SELECT @locked AS Locked;
    `);
  if (lock.recordset[0]?.Locked) throw new Error('شهر المرتبات مقفول؛ يلزم تسوية محاسبية مستقلة');
  const refType = buildMonthlySalaryRefType(month);
  const ledger = await req().input('month',sql.NVarChar(7),month).input('from',sql.Date,args.effectiveFrom)
    .input('last',sql.Date,change.last).input('ref',sql.NVarChar(80),refType)
    .query(`
      SELECT ID, BranchID, EntryDate, EntryDirection, EntryReason, Amount, PayrollMonth,
             RefType, RefID, CashMoveID, AttendanceID, Notes
      FROM dbo.TblEmpLedgerEntry WITH (UPDLOCK,HOLDLOCK)
      WHERE EmpID=@emp AND IsVoided=0
      AND (PayrollMonth=@month OR (PayrollMonth IS NULL AND EntryDate BETWEEN @from AND @last)
        OR (EntryReason=N'monthly_salary' AND (RefType=@ref OR EntryDate BETWEEN @from AND @last)))
      AND EntryReason IN(N'monthly_salary',N'hourly_wage',N'settlement')
    `);
  if (ledger.recordset.some(r=>r.EntryReason !== 'monthly_salary')) {
    throw new Error('توجد أجور يومية أو تسويات مرتبطة بالشهر؛ يلزم مراجعة الدفتر');
  }
  const before = new Map<number, (typeof ledger.recordset)[number]>();
  for (const r of ledger.recordset) {
    const id=Number(r.BranchID);
    if (!args.allowedBranchIds.has(id) || before.has(id) || r.EntryDirection!=='credit' ||
        r.PayrollMonth!==month || r.RefType!==refType || Number(r.RefID)!==args.empId ||
        r.CashMoveID!=null || r.AttendanceID!=null || date(r.EntryDate).slice(0,7)!==month) {
      throw new Error('يوجد قيد مرتب غير مطابق أو مكرر؛ يلزم مراجعة الدفتر');
    }
    before.set(id,r);
  }
  const target=new Map(change.replacement.map(p=>[p.branchId,p.monthlySalary]));
  const ledgerUnchanged=before.size===target.size && [...target].every(([id,amount])=>Number(before.get(id)?.Amount)===amount);
  if (change.unchanged && ledgerUnchanged) return { total:change.total, branchCount:target.size, unchanged:true };
  if (!change.unchanged) {
    for (const p of change.shorten) {
      await req().input('id',sql.Int,p.planId).input('to',sql.Date,p.effectiveTo)
        .query('UPDATE dbo.TblEmpBranchPayrollPlan SET EffectiveTo=@to,UpdatedAt=SYSDATETIME() WHERE EmpID=@emp AND PlanID=@id AND IsActive=1');
    }
    for (const id of change.deactivate) {
      await req().input('id',sql.Int,id)
        .query('UPDATE dbo.TblEmpBranchPayrollPlan SET IsActive=0,UpdatedAt=SYSDATETIME() WHERE EmpID=@emp AND PlanID=@id AND IsActive=1');
    }
    for (const p of change.restore) {
      const source=impacted.find(x=>x.branchId===p.branchId);
      if (!source) throw new Error('تعذر استعادة اتفاقية الشهر القادم');
      // Copy the original rates/notes rather than replacing future terms.
      await req().input('id',sql.Int,source.planId).input('from',sql.Date,p.effectiveFrom).input('to',sql.Date,p.effectiveTo)
        .query(`
          INSERT dbo.TblEmpBranchPayrollPlan(EmpID,BranchID,PayType,HourlyRate,DailyRate,MonthlySalary,EffectiveFrom,EffectiveTo,IsActive,SourceNotes)
          SELECT EmpID,BranchID,PayType,HourlyRate,DailyRate,MonthlySalary,@from,@to,1,SourceNotes
          FROM dbo.TblEmpBranchPayrollPlan WHERE EmpID=@emp AND PlanID=@id
        `);
    }
    for (const p of change.replacement) {
      // Existing unique index includes inactive rows: update the exact month key,
      // preserving its previous contents in the audit, rather than deleting it.
      await req().input('branch',sql.Int,p.branchId).input('amount',sql.Decimal(12,2),p.monthlySalary)
        .input('from',sql.Date,p.effectiveFrom).input('to',sql.Date,p.effectiveTo).query(`
          UPDATE dbo.TblEmpBranchPayrollPlan SET PayType=N'monthly',HourlyRate=NULL,DailyRate=NULL,
            MonthlySalary=@amount,EffectiveTo=@to,IsActive=1,UpdatedAt=SYSDATETIME(),
            SourceNotes=N'Current month salary correction'
          WHERE EmpID=@emp AND BranchID=@branch AND EffectiveFrom=@from;
          IF @@ROWCOUNT=0
            INSERT dbo.TblEmpBranchPayrollPlan(EmpID,BranchID,PayType,MonthlySalary,EffectiveFrom,EffectiveTo,IsActive,SourceNotes)
            VALUES(@emp,@branch,N'monthly',@amount,@from,@to,1,N'Current month salary correction');
        `);
    }
  }
  for (const [branch,row] of before) {
    if (!target.has(branch)) {
      await req().input('id',sql.Int,Number(row.ID)).query(`
        UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1,VoidReason=N'Current month salary correction',UpdatedAt=SYSDATETIME()
        WHERE EmpID=@emp AND ID=@id AND IsVoided=0
      `);
    }
  }
  for (const [branch,amount] of target) {
    const existing=before.get(branch);
    if (existing) {
      if (Number(existing.Amount)!==amount) await req().input('id',sql.Int,Number(existing.ID)).input('amount',sql.Decimal(12,2),amount)
        .query('UPDATE dbo.TblEmpLedgerEntry SET Amount=@amount,UpdatedAt=SYSDATETIME() WHERE EmpID=@emp AND ID=@id AND IsVoided=0');
    } else {
      await req().input('branch',sql.Int,branch).input('amount',sql.Decimal(12,2),amount)
        .input('month',sql.NVarChar(7),month).input('date',sql.Date,change.last).input('ref',sql.NVarChar(80),refType)
        .input('note',sql.NVarChar(500),buildMonthlySalaryNote(month)).input('user',sql.Int,args.userId).query(`
          INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,
            RefType,RefID,CashMoveID,AttendanceID,Notes,IsVoided,CreatedByUserID,CreatedAt)
          VALUES(@branch,@emp,@date,N'credit',N'monthly_salary',@amount,@month,@ref,@emp,NULL,NULL,@note,0,@user,SYSDATETIME())
        `);
    }
  }
  await req().input('from',sql.Date,args.effectiveFrom).input('scope',sql.NVarChar(20),args.scope)
    .input('before',sql.NVarChar(sql.MAX),JSON.stringify({plans:raw.recordset,ledger:ledger.recordset}))
    .input('after',sql.NVarChar(sql.MAX),JSON.stringify({kind:'current_month_only',...change}))
    .input('user',sql.Int,args.userId).query(`
      INSERT dbo.TblEmpBranchPayrollAudit(EmpID,EffectiveFrom,OldPayrollScope,NewPayrollScope,BeforeJson,AfterJson,ChangedByUserID)
      VALUES(@emp,@from,@scope,@scope,@before,@after,@user)
    `);
  return {total:change.total,branchCount:target.size,unchanged:false};
}
