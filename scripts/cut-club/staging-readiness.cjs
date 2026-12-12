'use strict';
// Non-interactive read-only preflight. Reuse the existing private staging
// tunnel and injected secret; never load production configuration.
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const sql=require('mssql');

function summarizeReadiness(sets){
  const rows=sets.flat();
  const blockers=[];
  const identity=rows.find(r=>'DatabaseName' in r);
  if(identity?.DatabaseName!=='last132_agent'||identity?.LoginName!=='drvo_agent')blockers.push('STAGING_IDENTITY');
  if(!(Number(identity?.CompatibilityLevel)>=130))blockers.push('COMPATIBILITY');
  const required=rows.filter(r=>'RequiredObject' in r);
  const expectedObjects=["Tenant","Location","TblPaymentMethods","TblSettingValues","TblClient","TblClientInventory","TblLoyaltyStoreItem","TblPro","TblinvServHead","TblinvServDetail","TblinvServPayment","TblCashMove","TblInventoryUsageLog","CutClubVoucherInvoiceClaim","TblPosSaleRequest","TreasuryMovementRegistry","TblLoyaltyPointLedger","TblSensitiveActionAuditLog"];
  const reportedObjects=new Set(required.map(r=>r.RequiredObject));
  if(required.length!==expectedObjects.length||reportedObjects.size!==expectedObjects.length||
     !expectedObjects.every(name=>reportedObjects.has(name)))blockers.push('SCHEMA_REPORT_INCOMPLETE');
  for(const row of required)if(row.Status!=='PASS')blockers.push('SCHEMA_'+row.RequiredObject);
  const trigger=rows.find(r=>r.ObjectName==='InsCashMoveSales');
  const validHash=h=>typeof h==='string'&&/^[A-F0-9]{64}$/i.test(h);
  if(!validHash(trigger?.DefinitionHash)||trigger?.Disabled!==false||trigger?.CutClubMarker!==1||trigger?.DecemberMarker!==1)blockers.push('TRIGGER_REVIEW');
  const earn=rows.find(r=>r.ObjectName==='sp_Loyalty_EarnPointsFromSale');
  if(!validHash(earn?.DefinitionHash))blockers.push('LOYALTY_PROCEDURE_HASH');
  if(!rows.some(r=>Number.isSafeInteger(r.LegacyBranchId)&&r.LegacyBranchId>0&&r.LegacyBranchId!==2&&r.Status==='active'))blockers.push('ACTIVE_BRANCH');
  if(!rows.some(r=>r.PaymentReadiness==='PASS'))blockers.push('PAYMENT_READINESS');
  for(const [item,service] of [[15,39],[16,22],[17,11],[18,9]]){
    const match=rows.filter(r=>r.ItemID===item&&'MappingStatus' in r);
    if(match.length!==1||match[0].ApprovedServiceID!==service||match[0].MappingStatus!=='PASS')blockers.push('REWARD_MAPPING_'+item);
  }
  if(!rows.some(r=>r.Result==='READ_ONLY_REPORT_COMPLETE'))blockers.push('REPORT_INCOMPLETE');
  return {status:blockers.length?'BLOCKED':'METADATA_READY_FOR_REVIEW',blockers,
    next:'Manual definition review and explicit staging approval still required'};
}

async function main(){
  if(process.env.CUT_CLUB_STAGING_READINESS!=='true'||!process.env.DRVO_STAGING_DB_PASSWORD){
    console.error('CUT_CLUB_STAGING_READINESS_PREREQUISITES_REQUIRED');
    return 2;
  }
  const pool=new sql.ConnectionPool({
    server:'127.0.0.1',port:14330,database:'last132_agent',user:'drvo_agent',
    password:process.env.DRVO_STAGING_DB_PASSWORD,
    options:{encrypt:false,trustServerCertificate:true},
    connectionTimeout:10000,requestTimeout:30000,pool:{min:0,max:1,idleTimeoutMillis:5000},
  });
  try{
    await pool.connect();
    const result=await pool.request().query(readFileSync(join(__dirname,'../../docs/cut-club/sql/staging-readiness-report.sql'),'utf8'));
    const summary=summarizeReadiness(result.recordsets);
    console.log(JSON.stringify({summary,report:result.recordsets},null,2));
    return summary.status==='BLOCKED'?2:0;
  }finally{await pool.close();}
}
module.exports={summarizeReadiness};
if(require.main===module)main().then(code=>{process.exitCode=code;}).catch(()=>{
  // Driver errors may include server details or SQL text; do not log them.
  console.error('CUT_CLUB_STAGING_READINESS_FAILED');process.exitCode=1;
});
