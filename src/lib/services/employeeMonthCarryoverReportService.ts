import 'server-only';
import { getPool, sql } from '@/lib/db';
import { MONTH_CARRYOVER_REF_PREFIX } from '@/lib/hr/employeeMonthCarryover';
import { buildCarryoverReport,isValidCarryoverReportDate,type CarryoverReportDirection,type CarryoverReportRow } from '@/lib/hr/employeeMonthCarryoverReport';

/** Caller must authorize the tenant/branch first. Transaction support allows a rollback-only SQL acceptance test. */
export async function getEmployeeMonthCarryoverReport(p:{
  tenantId:string;branchId:number;from:string;to:string;direction:CarryoverReportDirection;
},transaction?:sql.Transaction) {
  if(!p.tenantId||!Number.isSafeInteger(p.branchId)||p.branchId<=0||
     !isValidCarryoverReportDate(p.from)||!isValidCarryoverReportDate(p.to)||p.from>p.to||
     !['credit','debit'].includes(p.direction))throw Error('Invalid carryover report scope');
  const request=transaction?new sql.Request(transaction):(await getPool()).request();
  const result=await request
    .input('tenant',sql.UniqueIdentifier,p.tenantId)
    .input('branch',sql.Int,p.branchId)
    .input('from',sql.Date,p.from).input('to',sql.Date,p.to)
    .input('direction',sql.NVarChar(10),p.direction)
    .input('prefix',sql.NVarChar(80),MONTH_CARRYOVER_REF_PREFIX+'%')
    .query(`
      SELECT l.ID,e.EmpName,b.BranchName,CONVERT(varchar(10),l.EntryDate,23) AS EntryDate,
        l.Amount,l.EntryDirection,l.RefType
      FROM dbo.TblEmpLedgerEntry l
      INNER JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
      INNER JOIN dbo.TblBranch b ON b.BranchID=l.BranchID
      WHERE l.BranchID=@branch AND l.IsVoided=0 AND l.CashMoveID IS NULL
        AND l.EntryReason=N'settlement' AND l.RefType LIKE @prefix
        AND l.EntryDirection=@direction AND l.EntryDate BETWEEN @from AND @to
        AND EXISTS(SELECT 1 FROM dbo.Location loc WHERE loc.TenantId=@tenant AND loc.LegacyBranchId=l.BranchID)
      ORDER BY l.EntryDate DESC,l.ID DESC
    `);
  const rows:CarryoverReportRow[]=result.recordset.map(r=>({
    id:Number(r.ID),employeeName:String(r.EmpName),branchName:String(r.BranchName),
    date:String(r.EntryDate),amount:Number(r.Amount),direction:r.EntryDirection,
    reference:String(r.RefType),reversedEntry:String(r.RefType).endsWith(':reverse'),
  }));
  return buildCarryoverReport(p.from,p.to,p.direction,rows);
}
