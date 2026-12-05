#!/usr/bin/env npx tsx
/** Synthetic employee and paired entries in a rollback-only staging transaction. */
import Module from 'node:module';
import { randomUUID } from 'node:crypto';
const mod=Module as unknown as {_load:(name:string,parent:unknown,isMain:boolean)=>unknown};
const native=mod._load;
mod._load=function(name,parent,isMain){return name==='server-only'?{}:native.call(mod,name,parent,isMain);};
function assert(ok:unknown,message:string):asserts ok{
 if(!ok)throw new Error(message);
 console.log('PASS: '+message);
}
async function main(){
 if(process.env.DB_DATABASE!=='last132_agent'||process.env.DB_USER!=='drvo_agent'||
    process.env.CLOUD_DB_NAME!=='last132_agent'||process.env.CLOUD_DB_USER!=='drvo_agent'||
    process.env.DB_SERVER!=='127.0.0.1'||process.env.DB_PORT!=='14330'||
    process.env.CLOUD_DB_SERVER!=='127.0.0.1'||process.env.CLOUD_DB_PORT!=='14330'||
    !process.env.DRVO_STAGING_DB_PASSWORD)throw Error('REFUSED: dedicated staging configuration required');
 process.env.EMP_LEDGER_DUAL_WRITE_ENABLED='true';
 const {getPool,closePool,sql}=await import('@/lib/db');
 const {applyEmployeeMonthCarryover,applyEmployeeMonthCarryoverReversal}=await import('@/lib/services/employeeMonthCarryoverService');
 const {getEmployeeMonthlyBranchBalance}=await import('@/lib/services/employeeLedgerService');
 const {nextCarryoverMonth}=await import('@/lib/hr/employeeMonthCarryover');
 const {getCairoCalendarDate}=await import('@/lib/businessDate');
 const db=await getPool();
 let empId:number|undefined;
 try{
  const who=await db.request().query('SELECT DB_NAME() AS db,SUSER_SNAME() AS login');
  assert(who.recordset[0].db==='last132_agent'&&who.recordset[0].login==='drvo_agent','staging identity verified');
  const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   const req=()=>new sql.Request(tx);
   const fixture=await req().query(`
     SELECT TOP 1 l.TenantId,l.LegacyBranchId FROM dbo.Location l
     JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId AND b.IsActive=1
     WHERE l.Status=N'active' ORDER BY l.LegacyBranchId
   `);
   assert(fixture.recordset.length===1,'active staging tenant branch');
   const tenantId=String(fixture.recordset[0].TenantId),branchId=Number(fixture.recordset[0].LegacyBranchId);
   const user=await req().query('SELECT TOP 1 UserID FROM dbo.TblUser ORDER BY UserID');
   assert(user.recordset.length===1,'audit actor exists');
   const sourceMonth=getCairoCalendarDate().slice(0,7),destinationMonth=nextCarryoverMonth(sourceMonth);
   const created=await req().input('tenant',sql.UniqueIdentifier,tenantId)
    .input('date',sql.Date,sourceMonth+'-01').query(`
     INSERT dbo.TblEmp(TenantId,EmpName,isActive,EmploymentType,PayrollMethod,DayOffPolicy,
       IsPayrollEnabled,IsAttendanceExempt,SalaryType,PayrollScope,PayrollScopeEffectiveFrom)
     VALUES(@tenant,N'DRVO-434 synthetic rollback test',1,N'full_time',N'monthly',N'none',1,1,
       N'monthly',N'branch_monthly',@date);
     SELECT EmpID FROM dbo.TblEmp WHERE EmpID=SCOPE_IDENTITY() AND TenantId=@tenant;
    `);
   empId=Number(created.recordset[0].EmpID);
   assert(Number.isSafeInteger(empId)&&empId>0,'synthetic employee created');
   await req().input('emp',sql.Int,empId).input('branch',sql.Int,branchId)
    .input('month',sql.NVarChar(7),sourceMonth).input('date',sql.Date,sourceMonth+'-01').query(`
      INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,IsVoided)
      VALUES(@branch,@emp,@date,N'credit',N'hourly_wage',2348.83,@month,0),
            (@branch,@emp,@date,N'debit',N'advance',250,@month,0)
    `);
   const p={tenantId,userId:Number(user.recordset[0].UserID),empId,branchId,sourceMonth,destinationMonth,
     amount:2098.83,expectedSourceBalance:2098.83,expectedDestinationBalance:0,requestKey:randomUUID()};
   const {getEmployeeMonthCarryoverReport}=await import('@/lib/services/employeeMonthCarryoverReportService');
   const {getMonthDateRange}=await import('@/lib/reportMonthUtils');
   const period=(month:string)=>{
     const [year,m]=month.split('-').map(Number);
     const range=getMonthDateRange(year,m);
     return {from:range.startDate,to:range.endDate};
   };
   const report=(month:string,direction:'credit'|'debit',tenant=tenantId)=>
     getEmployeeMonthCarryoverReport({tenantId:tenant,branchId,...period(month),direction},tx);
   const beforeSource=await report(sourceMonth,'debit');
   const beforeDest=await report(destinationMonth,'credit');
   const beforeSourceCredit=await report(sourceMonth,'credit');
   const beforeDestDebit=await report(destinationMonth,'debit');
   const result=await applyEmployeeMonthCarryover(tx,p);
   assert(result.success&&!result.idempotentReplay,'paired carryover posted');
   assert(await getEmployeeMonthlyBranchBalance(empId,branchId,sourceMonth,tx)===0,'source balance zero');
   assert(await getEmployeeMonthlyBranchBalance(empId,branchId,destinationMonth,tx)===2098.83,'destination balance 2098.83');
   const replay=await applyEmployeeMonthCarryover(tx,p);
   assert(replay.idempotentReplay&&replay.sourceEntryId===result.sourceEntryId&&replay.destinationEntryId===result.destinationEntryId,'retry returns same two entries');
   let stale=false;
   try{await applyEmployeeMonthCarryover(tx,{...p,requestKey:randomUUID()});}
   catch(e){stale=e instanceof Error&&e.message.includes('تغير الرصيد');}
   assert(stale,'stale preview cannot post again');
   const verify=await req().input('emp',sql.Int,empId).query(`
    SELECT COUNT(*) AS n,SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END) AS total,
      SUM(CASE WHEN CashMoveID IS NOT NULL THEN 1 ELSE 0 END) AS cashLinks
    FROM dbo.TblEmpLedgerEntry WHERE EmpID=@emp AND IsVoided=0
   `);
   assert(Number(verify.recordset[0].n)===4&&Number(verify.recordset[0].total)===2098.83&&Number(verify.recordset[0].cashLinks)===0,'no duplicate entries or cash movements, total conserved');
   const sourceReport=await report(sourceMonth,'debit');
   const destReport=await report(destinationMonth,'credit');
   const linkedSource=sourceReport.rows.filter(r=>r.reference===result.reference);
   const linkedDest=destReport.rows.filter(r=>r.reference===result.reference);
   assert(linkedSource.length===1&&linkedSource[0].id===result.sourceEntryId&&linkedSource[0].amount===p.amount&&linkedSource[0].direction==='debit'&&!linkedSource[0].reversedEntry,'source expense report shows one original debit');
   assert(linkedDest.length===1&&linkedDest[0].id===result.destinationEntryId&&linkedDest[0].amount===p.amount&&linkedDest[0].direction==='credit'&&!linkedDest[0].reversedEntry,'destination income report shows one original credit');
   assert(Math.round((sourceReport.total-beforeSource.total)*100)===Math.round(p.amount*100)&&Math.round((destReport.total-beforeDest.total)*100)===Math.round(p.amount*100),'report totals increase exactly once by transfer amount');
   assert(!(await report(sourceMonth,'credit')).rows.some(r=>r.reference===result.reference)&&!(await report(destinationMonth,'debit')).rows.some(r=>r.reference===result.reference),'original transfer excluded from opposite period directions');
   assert((await report(sourceMonth,'debit',randomUUID())).rows.length===0,'report excludes other tenant');
   const reversal={tenantId,userId:p.userId,empId,branchId,reference:result.reference,reason:'DRVO-434 staging reversal'};
   const reversed=await applyEmployeeMonthCarryoverReversal(tx,reversal);
   assert(reversed.success&&!reversed.idempotentReplay,'paired reversal posted');
   assert(await getEmployeeMonthlyBranchBalance(empId,branchId,sourceMonth,tx)===2098.83,'source balance restored');
   assert(await getEmployeeMonthlyBranchBalance(empId,branchId,destinationMonth,tx)===0,'destination balance restored');
   const replayReverse=await applyEmployeeMonthCarryoverReversal(tx,reversal);
   assert(replayReverse.idempotentReplay,'reversal is idempotent');
   const reversalIncome=await report(sourceMonth,'credit');
   const reversalExpense=await report(destinationMonth,'debit');
   assert(reversalIncome.rows.filter(r=>r.reference===reversed.reference&&r.reversedEntry&&r.amount===p.amount).length===1&&reversalExpense.rows.filter(r=>r.reference===reversed.reference&&r.reversedEntry&&r.amount===p.amount).length===1,'report shows compensating reversal once in each opposite direction');
   assert(Math.round((reversalIncome.total-beforeSourceCredit.total)*100)===Math.round(p.amount*100)&&Math.round((reversalExpense.total-beforeDestDebit.total)*100)===Math.round(p.amount*100),'reversal gross totals reconcile exactly');
   assert((await report(sourceMonth,'debit')).rows.filter(r=>r.reference===result.reference).length===1&&(await report(destinationMonth,'credit')).rows.filter(r=>r.reference===result.reference).length===1,'reversal preserves original report rows');
   const after=await req().input('emp',sql.Int,empId).query(`
     SELECT COUNT(*) AS n,SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END) AS total,
       SUM(CASE WHEN CashMoveID IS NOT NULL THEN 1 ELSE 0 END) AS cashLinks
     FROM dbo.TblEmpLedgerEntry WHERE EmpID=@emp AND IsVoided=0
   `);
   assert(Number(after.recordset[0].n)===6&&Number(after.recordset[0].total)===2098.83&&Number(after.recordset[0].cashLinks)===0,'original audit preserved with two compensating noncash rows');
  }finally{await tx.rollback();}
  if(empId!==undefined){
   const proof=await db.request().input('emp',sql.Int,empId).query(`
     SELECT (SELECT COUNT(*) FROM dbo.TblEmp WHERE EmpID=@emp)
          +(SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE EmpID=@emp) AS n
   `);
   assert(Number(proof.recordset[0].n)===0,'rollback leaves zero synthetic rows');
  }
 }finally{await closePool();}
}
main().catch(e=>{console.error('DRVO-434 smoke failed:',e instanceof Error?e.message:'unknown');process.exitCode=1;});
