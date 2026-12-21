// No business-row reads and no raw schema/connection values in logs or artifacts.
const sql = require('mssql');
const required = {
  TblBranch:['BranchID','IsActive'],
  TblNewDay:['ID','BranchID','NewDay','Status'],
  TblShiftMove:['ID','BranchID','UserID','ShiftID','NewDay'],
  TblShift:['ShiftID'],
  TblUser:['UserID'],
  TblEmp:['EmpID','TenantId','EmpName','isActive'],
  TblEmpBranchAssignment:['EmpID','BranchID'],
  TblEmpTemporaryBranchTransfer:['EmpID','ToBranchID'],
  TblExpCatEmpMap:['ID','EmpID','ExpINID','IsActive','TxnKind','ModifiedDate'],
  TblExpINCat:['ExpINID','TenantId','CatName','ExpINType'],
  TblPaymentMethods:['PaymentID','TenantId'],
  Location:['TenantId','LegacyBranchId'],
  TblCashMove:['ID','invID','invType','invDate','invTime','ClientID','ExpINID','GrandTolal','inOut','Notes','ShiftMoveID','PaymentMethodID','BranchID','BusinessDayID','IsReversed','ReversalOfCashMoveId'],
  TblEmpLedgerEntry:['ID','EmpID','BranchID','EntryDate','EntryReason','EntryDirection','Amount','PayrollMonth','RefType','RefID','CashMoveID','AttendanceID','Notes','IsVoided','CreatedByUserID','CreatedAt'],
};
async function run() {
  const password = process.env.DRVO_STAGING_DB_PASSWORD;
  if (!password) throw new Error('Missing dedicated staging connection');
  const pool = await new sql.ConnectionPool({server:'127.0.0.1',port:14330,database:'last132_agent',
    user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},
    connectionTimeout:12000,requestTimeout:12000}).connect();
  try {
    const got = await pool.request().query("SELECT CASE WHEN DB_NAME()=N'last132_agent' AND SUSER_SNAME()=N'drvo_agent' THEN 1 ELSE 0 END AS ok");
    if (got.recordset[0]?.ok !== 1) throw new Error('Unexpected staging identity');
    const req = pool.request();
    const placeholders=Object.keys(required).map((name,i)=>{req.input('t'+i,sql.NVarChar(128),name);return '@t'+i;});
    const result = await req.query(`SELECT t.name AS t,c.name AS c,ty.name AS datatype,c.max_length,c.precision,c.scale,c.is_nullable,c.is_identity
      FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.columns c ON c.object_id=t.object_id
      JOIN sys.types ty ON ty.user_type_id=c.user_type_id
      WHERE s.name=N'dbo' AND t.name IN (${placeholders.join(',')});`);
    const seen = new Set(result.recordset.map(row=>(row.t+':'+row.c).toLowerCase()));
    const keys = Object.entries(required).flatMap(([table,cols])=>cols.map(col=>(table+':'+col).toLowerCase()));
    const matching=keys.filter(key=>seen.has(key)).length;
    console.log('Dedicated staging identity verified; bounded catalog fields present: '+matching+'/'+keys.length);
    const checks = await pool.request().query(`SELECT cc.definition,cc.is_disabled,cc.is_not_trusted
      FROM sys.check_constraints cc WHERE cc.parent_object_id=OBJECT_ID(N'dbo.TblEmpLedgerEntry',N'U')
      AND CHARINDEX(N'EntryReason',cc.definition)>0;`);
    const reasonChecks = checks.recordset.filter(check=>!check.is_disabled);
    const explicitSupport=reasonChecks.length === 1 && !reasonChecks[0].is_not_trusted
      && /N?'deduction'/i.test(reasonChecks[0].definition)
      && /N?'advance'/i.test(reasonChecks[0].definition)
      && !/<>|NOT\s+IN|!=/i.test(reasonChecks[0].definition);
    console.log('Active trusted ledger reason CHECK explicitly lists deduction: '+(explicitSupport?'yes':'no'));
    if (!explicitSupport) throw new Error('Typed deduction reason not verified in staging catalog');
    if (matching!==keys.length) throw new Error('Required staging catalog shape incomplete; no fixture promotion');
  } finally {await pool.close();}
}
run().catch(()=>{console.error('Staging catalog verification did not complete; no schema or row output.');process.exitCode=1;});
