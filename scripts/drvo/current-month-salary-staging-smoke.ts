#!/usr/bin/env npx tsx
/** Real SQL acceptance for #423. Synthetic employee; every write rolls back. */
import Module from 'node:module';
const mod = Module as unknown as { _load: (name:string,parent:unknown,isMain:boolean)=>unknown };
const nativeLoad=mod._load;
mod._load=function(name,parent,isMain){return name==='server-only'?{}:nativeLoad.call(mod,name,parent,isMain);};

function assert(ok:unknown,message:string): asserts ok {
  if (!ok) throw new Error(message);
  console.log('PASS: '+message);
}
async function main(){
  if (process.env.DB_DATABASE!=='last132_agent' || process.env.DB_USER!=='drvo_agent' ||
      process.env.CLOUD_DB_NAME!=='last132_agent' || process.env.CLOUD_DB_USER!=='drvo_agent' ||
      process.env.DB_SERVER!=='127.0.0.1' || process.env.DB_PORT!=='14330' ||
      process.env.CLOUD_DB_SERVER!=='127.0.0.1' || process.env.CLOUD_DB_PORT!=='14330' ||
      !process.env.DRVO_STAGING_DB_PASSWORD) throw new Error('REFUSED: dedicated staging configuration required');
  process.env.EMP_LEDGER_DUAL_WRITE_ENABLED='true';
  const {getPool,closePool,sql}=await import('@/lib/db');
  const {applyCurrentMonthSalaryCorrection}=await import('@/lib/payroll/applyCurrentMonthSalaryCorrection');
  const db=await getPool();
  try {
    const who=await db.request().query('SELECT DB_NAME() AS db,SUSER_SNAME() AS login');
    assert(who.recordset[0].db==='last132_agent' && who.recordset[0].login==='drvo_agent','staging identity verified');
    const tx=new sql.Transaction(db);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    let empId:number|undefined;
    try {
      const req=()=>new sql.Request(tx);
      const fixture=await req().query(`
        SELECT TOP 1 l.TenantId,MIN(l.LegacyBranchId) AS a,MAX(l.LegacyBranchId) AS b
        FROM dbo.Location l INNER JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId AND b.IsActive=1
        WHERE l.LegacyBranchId IS NOT NULL AND l.Status=N'active'
        GROUP BY l.TenantId HAVING COUNT(DISTINCT l.LegacyBranchId)>=2
        ORDER BY l.TenantId
      `);
      assert(fixture.recordset.length===1,'two active branches of one staging tenant');
      const {TenantId,a,b}=fixture.recordset[0];
      const user=await req().query('SELECT TOP 1 UserID FROM dbo.TblUser ORDER BY UserID');
      assert(user.recordset.length===1,'staging audit actor exists');
      const userId=Number(user.recordset[0].UserID);
      const created=await req().input('tenant',sql.UniqueIdentifier,TenantId).query(`
        INSERT dbo.TblEmp(TenantId,EmpName,isActive,EmploymentType,PayrollMethod,DayOffPolicy,
          IsPayrollEnabled,IsAttendanceExempt,SalaryType,PayrollScope,PayrollScopeEffectiveFrom)
        VALUES(@tenant,N'DRVO-423 synthetic rollback test',1,N'full_time',N'monthly',N'none',1,1,
          N'monthly',N'branch_monthly','2099-10-01');
        SELECT EmpID FROM dbo.TblEmp WHERE EmpID=SCOPE_IDENTITY() AND TenantId=@tenant;
      `);
      empId=Number(created.recordset[0].EmpID);
      assert(Number.isSafeInteger(empId)&&empId>0,'synthetic employee created in transaction');
      const er=()=>req().input('emp',sql.Int,empId);
      await er().input('a',sql.Int,a).input('b',sql.Int,b).query(`
        INSERT dbo.TblEmpBranchPayrollPlan(EmpID,BranchID,PayType,MonthlySalary,EffectiveFrom,EffectiveTo,IsActive)
        VALUES(@emp,@a,N'monthly',6000,'2099-10-01',NULL,1),
              (@emp,@b,N'monthly',500,'2099-10-01','2099-11-30',1),
              (@emp,@b,N'monthly',900,'2099-12-01',NULL,1);
        INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,IsVoided)
        VALUES(@a,@emp,'2099-11-30',N'credit',N'monthly_salary',6000,N'2099-11',N'MonthlySalary:2099-11',@emp,0),
              (@a,@emp,'2099-11-15',N'debit',N'advance',300,N'2099-11',NULL,NULL,0),
              (@a,@emp,'2099-10-31',N'credit',N'monthly_salary',6000,N'2099-10',N'MonthlySalary:2099-10',@emp,0),
              (@b,@emp,'2099-12-31',N'credit',N'monthly_salary',900,N'2099-12',N'MonthlySalary:2099-12',@emp,0)
      `);
      const args={tx,empId,userId,today:'2099-11-30',effectiveFrom:'2099-11-01',scope:'branch_monthly' as const,
        branches:[{branchId:Number(a),enabled:true,monthlySalary:6000},{branchId:Number(b),enabled:true,monthlySalary:1000}],
        allowedBranchIds:new Set<number>([Number(a),Number(b)]),
        expectedBranches:[{branchId:Number(a),monthlySalary:6000},{branchId:Number(b),monthlySalary:500}]};
      const applied=await applyCurrentMonthSalaryCorrection(args);
      assert(applied.total===7000 && applied.branchCount===2 && !applied.unchanged,'corrected salary is 6000 + 1000');
      const read=await er().query(`
        SELECT BranchID,Amount,CashMoveID FROM dbo.TblEmpLedgerEntry
        WHERE EmpID=@emp AND PayrollMonth=N'2099-11' AND EntryReason=N'monthly_salary' AND IsVoided=0 ORDER BY BranchID
      `);
      assert(read.recordset.length===2 && Number(read.recordset[0].Amount)===6000 &&
        Number(read.recordset[1].Amount)===1000 && read.recordset.every(r=>r.CashMoveID==null),'exactly two noncash salary credits');
      const retained=await er().query(`
        SELECT
          (SELECT SUM(Amount) FROM dbo.TblEmpLedgerEntry WHERE EmpID=@emp AND PayrollMonth=N'2099-11' AND EntryReason=N'advance' AND IsVoided=0) AS advance,
          (SELECT SUM(Amount) FROM dbo.TblEmpLedgerEntry WHERE EmpID=@emp AND PayrollMonth=N'2099-10' AND IsVoided=0) AS priorLedger,
          (SELECT SUM(Amount) FROM dbo.TblEmpLedgerEntry WHERE EmpID=@emp AND PayrollMonth=N'2099-12' AND IsVoided=0) AS futureLedger,
          (SELECT SUM(MonthlySalary) FROM dbo.TblEmpBranchPayrollPlan WHERE EmpID=@emp AND IsActive=1 AND EffectiveFrom<='2099-10-31' AND (EffectiveTo IS NULL OR EffectiveTo>='2099-10-31')) AS priorPlan,
          (SELECT SUM(MonthlySalary) FROM dbo.TblEmpBranchPayrollPlan WHERE EmpID=@emp AND IsActive=1 AND EffectiveFrom<='2099-12-01' AND (EffectiveTo IS NULL OR EffectiveTo>='2099-12-01')) AS futurePlan
      `);
      const r=retained.recordset[0];
      assert(Number(r.advance)===300 && Number(r.priorLedger)===6000 && Number(r.futureLedger)===900 &&
        Number(r.priorPlan)===6500 && Number(r.futurePlan)===6900,'advances and other months unchanged');
      const retry=await applyCurrentMonthSalaryCorrection(args);
      assert(retry.unchanged && retry.total===7000,'retry is idempotent');
      let stale=false;
      try {await applyCurrentMonthSalaryCorrection({...args,branches:[{branchId:Number(a),enabled:true,monthlySalary:8000}]});}
      catch(e){stale=e instanceof Error && e.message.includes('بعد فتح النموذج');}
      assert(stale,'stale baseline rejected');
      const audit=await er().query('SELECT COUNT(*) AS n FROM dbo.TblEmpBranchPayrollAudit WHERE EmpID=@emp');
      assert(Number(audit.recordset[0].n)===1,'one audit record');
    } finally {
      await tx.rollback();
    }
    if (empId!==undefined){
      const residue=await db.request().input('emp',sql.Int,empId).query(`
        SELECT (SELECT COUNT(*) FROM dbo.TblEmp WHERE EmpID=@emp)+
          (SELECT COUNT(*) FROM dbo.TblEmpBranchPayrollPlan WHERE EmpID=@emp)+
          (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE EmpID=@emp)+
          (SELECT COUNT(*) FROM dbo.TblEmpBranchPayrollAudit WHERE EmpID=@emp) AS n
      `);
      assert(Number(residue.recordset[0].n)===0,'rollback left no synthetic employee, plan, ledger or audit rows');
    }
  } finally {await closePool();}
}
main().catch(e=>{console.error('DRVO-423 smoke failed:',e instanceof Error?e.message:String(e));process.exitCode=1;});
