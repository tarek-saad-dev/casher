import sql,{type ConnectionPool} from 'mssql';
import {createHmac} from 'node:crypto';
import {ownerResetQaEnabled} from './staffOwnerPasswordReset';
import {assertStaffEpochStagingDatabase} from './staffEpochStaging';

export type ResetAction='start'|'complete';
/** Shared SQL admission for the isolated public rehearsal. One global bucket
 * and one subject bucket per action. Global limit checked before allocating
 * a subject; live rows bounded by global admission, expired rows reclaimed.
 * No trust in request IP/forwarding headers; edge limits still mandatory. */
export async function admitOwnerReset(pool:ConnectionPool,action:ResetAction,subject:string):Promise<boolean>{
  const secret=process.env.OWNER_RESET_QA_ADMISSION_SECRET;
  if(!ownerResetQaEnabled()||!secret||!/^[a-f0-9]{64}$/.test(secret))throw new Error('OWNER_RESET_ADMISSION_DISABLED');
  if(!['start','complete'].includes(action)||typeof subject!=='string'||subject.length>256)throw new Error('OWNER_RESET_ADMISSION_INVALID');
  await assertStaffEpochStagingDatabase(pool);
  const digest=(s:string)=>createHmac('sha256',secret).update(s).digest('hex');
  const tx=new sql.Transaction(pool);await tx.begin();let committed=false;
  try{
    await assertStaffEpochStagingDatabase(tx);
    const result=await tx.request().input('global',sql.Char(64),digest(action+':global'))
      .input('subject',sql.Char(64),digest(action+':subject:'+subject))
      .input('globalLimit',sql.Int,action==='start'?30:120)
      .input('subjectLimit',sql.Int,action==='start'?1:5).query(`
      SET NOCOUNT ON;
      DECLARE @lock int,@now datetime2(3);
      EXEC @lock=sys.sp_getapplock @Resource=N'drvo:owner-reset-admission',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=3000;
      IF @lock<0 THROW 51065,'OWNER_RESET_ADMISSION_BUSY',1;
      SET @now=SYSUTCDATETIME();
      DELETE TOP (300) FROM dbo.OwnerResetAdmission WHERE WindowExpiresAtUtc<=@now;
      IF EXISTS(SELECT 1 FROM dbo.OwnerResetAdmission WHERE BucketKey=@global AND AttemptCount>=@globalLimit)
        BEGIN SELECT CAST(0 AS bit) AS allowed; RETURN; END;
      IF EXISTS(SELECT 1 FROM dbo.OwnerResetAdmission WHERE BucketKey=@global)
        UPDATE dbo.OwnerResetAdmission SET AttemptCount=AttemptCount+1 WHERE BucketKey=@global;
      ELSE INSERT dbo.OwnerResetAdmission VALUES(@global,DATEADD(MINUTE,1,@now),1);
      -- Count subject-denied attempts toward the global budget too; repeated
      -- abuse of one subject cannot avoid the aggregate cap.
      IF EXISTS(SELECT 1 FROM dbo.OwnerResetAdmission WHERE BucketKey=@subject AND AttemptCount>=@subjectLimit)
        BEGIN SELECT CAST(0 AS bit) AS allowed; RETURN; END;
      IF EXISTS(SELECT 1 FROM dbo.OwnerResetAdmission WHERE BucketKey=@subject)
        UPDATE dbo.OwnerResetAdmission SET AttemptCount=AttemptCount+1 WHERE BucketKey=@subject;
      ELSE INSERT dbo.OwnerResetAdmission VALUES(@subject,DATEADD(MINUTE,1,@now),1);
      SELECT CAST(1 AS bit) AS allowed;
      `);
    if(result.recordset?.length!==1||typeof result.recordset[0].allowed!=='boolean')throw new Error('OWNER_RESET_ADMISSION_RESULT');
    await tx.commit();committed=true;return result.recordset[0].allowed;
  }finally{if(!committed)await tx.rollback().catch(()=>{});}
}
