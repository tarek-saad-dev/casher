import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import sql from 'mssql';

// Existing legacy schema used solely to prepare the dedicated staging QA fixture.
// No production migration ID, no ledger mutation, no DROP or ALTER of existing tables.
// Refuses partially present schema rather than guessing how to repair it.
const path='db/migrations/create-employee-portal-accounts.sql';
const originalBlob='ddd8d6b564c0b99e4197890efe8e7c77e06a2449';
const columns=['ID','EmpID','TenantId','LoginName','PasswordHash','IsEnabled','MustChangePassword','FailedAttempts','LockedUntil','CreatedAt','UpdatedAt'];
async function main(){
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.HAWAI_DB_CLASS,'isolated');
  assert.equal(process.env.DB_DATABASE,'last132_agent');
  assert.equal(process.env.LOCAL_DB_NAME,'last132_agent');
  assert.equal(process.env.CLOUD_DB_NAME,'last132_agent');
  assert.equal(process.env.DB_USER,'drvo_agent');
  assert.ok(process.env.DRVO_STAGING_DB_PASSWORD);
  const source=readFileSync(path);
  const blob=createHash('sha1').update('blob '+source.length+'\0').update(source).digest('hex');
  assert.equal(blob,originalBlob,'Refuse modified legacy schema source');
  const pool=await new sql.ConnectionPool({server:'127.0.0.1',port:14330,database:'last132_agent',user:'drvo_agent',password:process.env.DRVO_STAGING_DB_PASSWORD!,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();
  try{
    const identity=await pool.request().query('SELECT DB_NAME() db,SUSER_SNAME() login');
    assert.equal(identity.recordset[0].db,'last132_agent');
    assert.equal(String(identity.recordset[0].login).toLowerCase(),'drvo_agent');
    const state=await pool.request().query("SELECT OBJECT_ID(N'dbo.TblEmployeePortalAccount',N'U') AS id");
    if(state.recordset[0].id==null){
      // Only execute the exact original, additive DDL. Identity is checked again
      // in the same batch immediately before CREATE; rollback on SQL failure.
      const batch=`SET XACT_ABORT ON;
IF DB_NAME() <> N'last132_agent' OR SUSER_SNAME() <> N'drvo_agent'
  THROW 51000, 'Refusing unexpected database identity', 1;
BEGIN TRY
  BEGIN TRANSACTION;
  ${source.toString('utf8')}
  IF OBJECT_ID(N'dbo.TblEmployeePortalAccount',N'U') IS NULL
    THROW 51001, 'Employee portal staging schema missing after fixture preparation', 1;
  COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;`;
      await pool.request().batch(batch);
      console.log('PASS existing employee portal schema initialized in dedicated staging only');
    }else{
      console.log('Existing staging employee portal table retained without modification');
    }
    const result=await pool.request().query("SELECT name FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.TblEmployeePortalAccount',N'U')");
    const present=new Set(result.recordset.map((r:{name:string})=>r.name));
    assert.ok(columns.every(c=>present.has(c)),'Incomplete existing staging schema; no repair attempted');
    console.log('PASS employee portal staging schema columns verified');
  }finally{await pool.close();}
}
void main().catch(err=>{console.error('Staging employee schema preparation failed:',err instanceof Error?err.message:String(err));process.exitCode=1;});
