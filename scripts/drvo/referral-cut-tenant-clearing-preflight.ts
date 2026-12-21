#!/usr/bin/env npx tsx
/** Read-only configuration proof for the CUT/CASHER_BOOT tenant on dedicated staging.
 * Does not assume the previously tested open shift belongs to this tenant.
 * No identifiers, names, balances, secrets or customer data are printed.
 * Never reassign global settings or payment/category ownership from this check.
 */
import sql from 'mssql';
async function main(){
  if(process.env.DRVO_REFERRAL_ROLLBACK_TEST!=='1'||process.env.DB_SERVER!=='127.0.0.1'||
     process.env.DB_PORT!=='14330'||process.env.DB_DATABASE!=='last132_agent'||process.env.DB_USER!=='drvo_agent'||
     process.env.CLOUD_DB_SERVER!=='127.0.0.1'||process.env.CLOUD_DB_PORT!=='14330'||
     process.env.CLOUD_DB_NAME!=='last132_agent'||process.env.CLOUD_DB_USER!=='drvo_agent')
    throw Error('CUT_CLEARING_STAGING_CONTRACT_REQUIRED');
  const password=process.env.DRVO_STAGING_DB_PASSWORD;if(!password)throw Error('STAGING_CREDENTIAL_REQUIRED');
  const pool=await new sql.ConnectionPool({server:'127.0.0.1',port:14330,database:'last132_agent',user:'drvo_agent',password,
    options:{encrypt:false,trustServerCertificate:true},connectionTimeout:15000,requestTimeout:30000}).connect();
  try{
    const identity=await pool.request().query('SELECT DB_NAME() db,SUSER_SNAME() login');
    if(identity.recordset[0]?.db!=='last132_agent'||String(identity.recordset[0]?.login).toLowerCase()!=='drvo_agent')
      throw Error('CUT_CLEARING_UNSAFE_DB');
    const result=await pool.request().query(`
      WITH settings AS (
        SELECT Name, COUNT(*) AS Matches,
          MAX(CASE WHEN TRY_CONVERT(int,Value)>0 AND Value=TRY_CONVERT(int,Value)
             THEN TRY_CONVERT(int,Value) END) AS SettingId
        FROM dbo.TblSettingValues
        WHERE Name IN(N'SplitClearingMethodID',N'SplitExpenseCatID',N'SplitIncomeCatID')
        GROUP BY Name
      )
      SELECT
       (SELECT COUNT(*) FROM dbo.Tenant WHERE Code=N'CASHER_BOOT' AND Status=N'active') AS ActiveCutTenant,
       (SELECT COUNT(*) FROM settings WHERE Matches=1 AND SettingId IS NOT NULL) AS ValidSettings,
       (SELECT COUNT(*) FROM settings s JOIN dbo.TblPaymentMethods p ON p.PaymentID=s.SettingId
        JOIN dbo.Tenant t ON t.TenantId=p.TenantId AND t.Code=N'CASHER_BOOT' AND t.Status=N'active'
        WHERE s.Name=N'SplitClearingMethodID' AND s.Matches=1 AND p.PaymentMethod=N'دفع متعدد - حساب تسوية') AS OwnedClearing,
       (SELECT COUNT(*) FROM settings s JOIN dbo.TblExpINCat c ON c.ExpINID=s.SettingId
        JOIN dbo.Tenant t ON t.TenantId=c.TenantId AND t.Code=N'CASHER_BOOT' AND t.Status=N'active'
        WHERE s.Name=N'SplitExpenseCatID' AND s.Matches=1 AND c.ExpINType=N'مصروفات' AND c.CatName=N'تحويل بين طرق الدفع - مصروف') AS OwnedExpense,
       (SELECT COUNT(*) FROM settings s JOIN dbo.TblExpINCat c ON c.ExpINID=s.SettingId
        JOIN dbo.Tenant t ON t.TenantId=c.TenantId AND t.Code=N'CASHER_BOOT' AND t.Status=N'active'
        WHERE s.Name=N'SplitIncomeCatID' AND s.Matches=1 AND c.ExpINType=N'ايرادات' AND c.CatName=N'تحويل بين طرق الدفع - إيراد') AS OwnedIncome,
       (SELECT COUNT(*) FROM dbo.TblPaymentMethods p JOIN dbo.Tenant t ON t.TenantId=p.TenantId
        WHERE t.Code=N'CASHER_BOOT' AND t.Status=N'active'
        AND NOT EXISTS(SELECT 1 FROM settings s WHERE s.Name=N'SplitClearingMethodID' AND s.SettingId=p.PaymentID)) AS OtherPaymentMethods;
    `);
    const row=result.recordset[0];
    const summary={activeCutTenant:Number(row?.ActiveCutTenant),validSettings:Number(row?.ValidSettings),ownedClearing:Number(row?.OwnedClearing),
      ownedExpense:Number(row?.OwnedExpense),ownedIncome:Number(row?.OwnedIncome),otherPaymentMethods:Number(row?.OtherPaymentMethods)};
    if(Object.values(summary).some(n=>!Number.isSafeInteger(n)||n<0))throw Error('CUT_CLEARING_INVALID_AUDIT_RESULT');
    console.log('CUT staging mixed-payment config counts:',summary);
    if(summary.activeCutTenant!==1||summary.validSettings!==3||summary.ownedClearing!==1||
      summary.ownedExpense!==1||summary.ownedIncome!==1||summary.otherPaymentMethods<2)
      throw Error('CUT_CLEARING_CONFIGURATION_BLOCKER: #491; no settings changed');
    console.log('PASS: CUT staging owns configured clearing and transfer categories. Not production proof or historical mapping verification.');
  }finally{await pool.close();}
}
main().catch(e=>{console.error(e instanceof Error?e.message:'CUT_CLEARING_PREFLIGHT_FAILED');process.exitCode=1;});
