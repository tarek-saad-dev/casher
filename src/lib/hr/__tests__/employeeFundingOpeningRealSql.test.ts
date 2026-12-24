import sql from 'mssql';
import { expect, it } from 'vitest';
import { projectEmployeeFundingOpening, type FundingOpeningRow } from '../employeeMonthCarryover';
import { employeeFundingOpeningSql, productClaimFundingOpeningSql } from '../../treasury/employeeFundingOpeningSql';
const password=process.env.EMP_FUNDING_DISPOSABLE_PASSWORD;
it.skipIf(!password)('executes exact scoped monthly reader, excludes reversal and foreign tenant', async()=>{
  const pool=await new sql.ConnectionPool({server:'127.0.0.1', database:'CasherFundingOpeningSmoke',user:'sa',password,options:{encrypt:false,trustServerCertificate:true}}).connect();
  const tenant='abc00000-0000-4000-8000-000000000001';
  try {
    await pool.request().batch(`
      CREATE TABLE dbo.TblEmp (EmpID int PRIMARY KEY,TenantId uniqueidentifier NOT NULL);
      CREATE TABLE dbo.TblEmpLedgerEntry (ID bigint IDENTITY PRIMARY KEY, EmpID int, BranchID int, RefType nvarchar(100),
        PayrollMonth varchar(7),EntryDate date,EntryDirection varchar(8),EntryReason varchar(20),
        Amount decimal(18,2),CashMoveID int NULL,IsVoided bit NOT NULL DEFAULT 0);
      INSERT dbo.TblEmp VALUES (1,'${tenant}'),(2,'${tenant}'),(3,'abc00000-0000-4000-8000-000000000002');
    `);
    for(const [employee,branch,amount,suffix,reversed] of [[1,1,11608.71,1,false],[2,2,6342.03,2,false],[1,1,5000,3,true],[3,1,9999,4,false]] as const){
      const ref='MonthCarryover:0c88ced1-1111-4111-8111-11111111111'+suffix;
      await pool.request().input('e',sql.Int,employee).input('b',sql.Int,branch).input('a',sql.Decimal(18,2),amount).input('r',sql.NVarChar(100),ref).query(`
        INSERT dbo.TblEmpLedgerEntry(EmpID,BranchID,RefType,PayrollMonth,EntryDate,EntryDirection,EntryReason,Amount) VALUES
        (@e,@b,@r,'2026-11','2026-11-30','debit','settlement',@a),
        (@e,@b,@r,'2026-12','2026-12-01','credit','settlement',@a)
        ${reversed ? ",(@e,@b,@r+':reverse','2026-11','2026-11-30','credit','settlement',@a),(@e,@b,@r+':reverse','2026-12','2026-12-01','debit','settlement',@a)" : ''};`);
    }
    const noProduct=await pool.request().input('branchId',sql.Int,1).input('tenantId',sql.UniqueIdentifier,tenant).input('month',sql.NVarChar(7),'2026-12').query(productClaimFundingOpeningSql);
    const sets=noProduct.recordsets as unknown as [any[],{present:number;typedCount:number}[]];
    expect(sets[0]).toHaveLength(0);expect(sets[1][0]).toMatchObject({present:0,typedCount:0});
    for(const [branchId,expected,count] of [[1,11608.71,6],[2,6342.03,2]]){
      const rows=(await pool.request().input('branchId',sql.Int,branchId).input('tenantId',sql.UniqueIdentifier,tenant)
        .input('month',sql.NVarChar(7),'2026-12').query<FundingOpeningRow>(employeeFundingOpeningSql)).recordset;
      expect(rows).toHaveLength(count);
      expect(projectEmployeeFundingOpening({month:'2026-12',branchId,rows:rows.map(r=>({...r,id:Number(r.id)})),actualInflow:0,actualOutflow:600}))
        .toMatchObject({status:'verified',openingEmployeeFunding:expected,actualInflow:0,actualOutflow:600});
    }
  }finally{await pool.close();}
},30000);
