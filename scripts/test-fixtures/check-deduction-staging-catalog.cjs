// No business-row reads and no raw schema/connection values in logs or artifacts.
const sql = require('mssql');
const fs = require('node:fs');
const path = require('node:path');
const required = {
  TblBranch:['BranchID','IsActive'],
  TblNewDay:['ID','BranchID','NewDay','Status'],
  TblShiftMove:['ID','BranchID','UserID','ShiftID','NewDay','BusinessDayID','StartDate','StartTime','EndDate','EndTime','Status'],
  TblShift:['ShiftID','ShiftName'],
  TblUser:['UserID','UserName'],
  TblEmp:['EmpID','TenantId','EmpName','isActive','Job'],
  TblEmpBranchAssignment:['ID','EmpID','BranchID','IsActive','EffectiveFrom','EffectiveTo','CanReceiveBookings'],
  TblEmpTemporaryBranchTransfer:['EmpID','ToBranchID'],
  TblExpCatEmpMap:['ID','EmpID','ExpINID','IsActive','TxnKind','ModifiedDate'],
  TblExpINCat:['ExpINID','TenantId','CatName','ExpINType'],
  TblPaymentMethods:['PaymentID','TenantId'],
  Location:['TenantId','LegacyBranchId','LocationId','BranchCode','Timezone','Status'],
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
    if (process.env.ROUTE_FIXTURE_PATH) {
      const target = path.resolve(process.env.ROUTE_FIXTURE_PATH);
      if (target !== path.join(path.resolve(process.env.RUNNER_TEMP), 'casher-route-fixture.sql')) throw Error('Not the runner-only fixture file');
      const reversalDefault = await pool.request().query(`SELECT d.definition FROM sys.default_constraints d
        JOIN sys.columns c ON c.object_id=d.parent_object_id AND c.column_id=d.parent_column_id
        WHERE c.object_id=OBJECT_ID(N'dbo.TblCashMove',N'U') AND c.name=N'IsReversed';`);
      if (reversalDefault.recordset.length!==1 || String(reversalDefault.recordset[0].definition).replace(/[()\s]/g,'')!=='0')
        throw Error('No safe known zero default for the cash liveness field');
      const primary = {TblBranch:'BranchID',TblNewDay:'ID',TblShiftMove:'ID',TblShift:'ShiftID',TblUser:'UserID',
        TblEmp:'EmpID',TblPaymentMethods:'PaymentID',TblExpINCat:'ExpINID',TblCashMove:'ID',TblEmpLedgerEntry:'ID'};
      const fixtureIdentities = new Set(['TblExpINCat','TblCashMove','TblEmpLedgerEntry']);
      const typed = new Map(result.recordset.map(row=>[(row.t+':'+row.c).toLowerCase(),row]));
      const typeOf = row => {
        const name = String(row.datatype).toLowerCase();
        if (['bit','int','bigint','smallint','tinyint','uniqueidentifier','date','datetime','smalldatetime','money','smallmoney'].includes(name)) return name;
        if (['time','datetime2','datetimeoffset'].includes(name) && Number.isInteger(row.scale) && row.scale>=0 && row.scale<=7) return name+'('+row.scale+')';
        if (['decimal','numeric'].includes(name)&&row.precision>=1&&row.precision<=38&&row.scale>=0&&row.scale<=row.precision) return name+'('+row.precision+','+row.scale+')';
        if (['char','varchar','nchar','nvarchar','binary','varbinary'].includes(name)) {
          if (row.max_length===-1 && ['varchar','nvarchar','varbinary'].includes(name)) return name+'(max)';
          const size = row.max_length / (name.startsWith('n')?2:1);
          if (Number.isInteger(size)&&size>0&&size<=8000) return name+'('+size+')';
        }
        throw Error('Unsupported required catalog column type');
      };
      const ddl = Object.entries(required).map(([table,columns])=>{
        const definitions = columns.map(column=>{
          const type=typeOf(typed.get((table+':'+column).toLowerCase()));
          if (column===primary[table]) {
            if (fixtureIdentities.has(table) && type!=='int') throw Error('Unexpected identity type');
            return '['+column+'] '+type+(fixtureIdentities.has(table)?' IDENTITY(4000,1)':'')+' PRIMARY KEY';
          }
          if(table==='TblCashMove'&&column==='IsReversed') return '[IsReversed] '+type+' NOT NULL DEFAULT (0)';
          const locationKey=table==='Location'&&['TenantId','LegacyBranchId'].includes(column);
          return '['+column+'] '+type+(locationKey?' NOT NULL':' NULL');
        });
        if(table==='Location') definitions.push('UNIQUE(TenantId,LegacyBranchId)');
        if(table==='TblEmpLedgerEntry') definitions.push("CHECK(EntryReason IN (N'deduction',N'advance'))");
        return 'CREATE TABLE dbo.['+table+']('+definitions.join(',')+');';
      });
      fs.writeFileSync(target, "IF DB_NAME() <> N'CasherDeductionRouteSmoke' THROW 51090, 'Refusing non-disposable route fixture', 1;\n"+ddl.join('\n'),{mode:0o600,flag:'wx'});
    }
  } finally {await pool.close();}
}
run().catch(()=>{console.error('Staging catalog verification did not complete; no schema or row output.');process.exitCode=1;});
