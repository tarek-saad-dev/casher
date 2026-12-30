import 'server-only';
import type {ConnectionPool} from 'mssql';
import {sql,getCurrentDbTarget} from '@/lib/db';
import {branchNow} from '@/lib/branch/repository';
import {readScopedClaimsReconciliationInTx,RECONCILIATION_REASONS,reconciliationFailureReason,type ReconciliationReason} from './scopedClaimsReconciliation';
export type ManagerReconciliationActor={userId:number;tenantId:string|null;membershipId:string|null};
type Aggregate=Awaited<ReturnType<typeof readScopedClaimsReconciliationInTx>>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const validReconciliationActor=(actor:ManagerReconciliationActor,tenant:string)=>Number.isSafeInteger(actor.userId)&&actor.userId>0&&
 typeof actor.tenantId==='string'&&actor.tenantId.toLowerCase()===tenant.toLowerCase()&&typeof actor.membershipId==='string'&&uuid.test(actor.membershipId);
const MAX_MS=5000;
const counts=['activeBookings','bookingClaimMismatches','activeHolds','holdClaimMismatches','expiredActiveHolds','orphanClaims','activeQueues','queueTimingMismatches','assignedAddons','addonTimingMismatches','conflictingIntervals'] as const;
export const emptyScopedManagerReport=(incompleteReason:ReconciliationReason='READ_UNAVAILABLE')=>({incompleteReason,ok:true as const,version:1 as const,scopeVerified:false,complete:false,structuralReady:false,rescheduleActivationReady:false as const,requiresIndependentReleaseReview:true as const,
 activeBookings:0,bookingClaimMismatches:0,activeHolds:0,holdClaimMismatches:0,expiredActiveHolds:0,orphanClaims:0,activeQueues:0,queueTimingMismatches:0,assignedAddons:0,addonTimingMismatches:0,conflictingIntervals:0});
export type ManagerReconciliationResult={denied:true}|{denied:false;report:ReturnType<typeof emptyScopedManagerReport>};
function fixedAggregate(value:Aggregate){
 if(!value.scopeVerified||!value.complete){
  const reason=RECONCILIATION_REASONS.includes(value.incompleteReason)&&value.incompleteReason!=='NONE'?value.incompleteReason:'READ_UNAVAILABLE';
  return emptyScopedManagerReport(reason);
 }
 if(counts.some(k=>!Number.isSafeInteger(value[k])||value[k]<0))return emptyScopedManagerReport('READ_UNAVAILABLE');
 if(counts.some(k=>value[k]>500000))return emptyScopedManagerReport('SOURCE_EVIDENCE_UNPROVEN');
 const report=emptyScopedManagerReport('NONE');report.scopeVerified=true;report.complete=true;
 for(const k of counts)report[k]=value[k];
 report.structuralReady=value.ready&&report.bookingClaimMismatches===0&&report.holdClaimMismatches===0&&report.expiredActiveHolds===0&&report.orphanClaims===0&&report.queueTimingMismatches===0&&report.addonTimingMismatches===0&&report.conflictingIntervals===0;
 return report;
}
/** Only the exact identity-proven local pool from the manager-specific readiness
 * callback. Read transaction always rolled back; no DML or schema action. */
export async function readManagerReconciliationFromProvenPool(db:ConnectionPool,actor:ManagerReconciliationActor,tenant:string,expectedDb:string,expectedLogin:string):Promise<ManagerReconciliationResult>{
 const unavailable=(reason:ReconciliationReason='READ_UNAVAILABLE')=>({denied:false as const,report:emptyScopedManagerReport(reason)});
 if(!validReconciliationActor(actor,tenant))return {denied:true};
 if(getCurrentDbTarget()!=='local'||!expectedDb||!expectedLogin)return unavailable('LOCAL_IDENTITY_UNPROVEN');
 const started=Date.now();const tx=new sql.Transaction(db);let begun=false,bounded=false,sourceReadStarted=false;let output:ManagerReconciliationResult=unavailable();
 try{
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);begun=true;
  const timeout=await tx.request().query<{LockTimeout:number}>('SELECT @@LOCK_TIMEOUT AS LockTimeout');
  if(timeout.recordset.length!==1||timeout.recordset[0].LockTimeout!==-1)return unavailable('TRANSACTION_UNPROVEN');
  bounded=true;await tx.request().batch('SET LOCK_TIMEOUT 250');
  const identity=await tx.request().input('db',sql.NVarChar(128),expectedDb).input('login',sql.NVarChar(128),expectedLogin)
   .query<{Bounded:number;Identity:number}>(`SELECT CASE WHEN @@LOCK_TIMEOUT=250 THEN 1 ELSE 0 END Bounded,
    CASE WHEN CONVERT(int,SERVERPROPERTY('EngineEdition')) IN(2,3,4) AND LOWER(DB_NAME())=LOWER(@db) AND LOWER(SUSER_SNAME())=LOWER(@login)
       AND LOWER(ORIGINAL_LOGIN())=LOWER(@login) AND USER_NAME() IS NOT NULL THEN 1 ELSE 0 END [Identity]`);
  if(identity.recordset.length!==1||identity.recordset[0].Bounded!==1)return unavailable('TRANSACTION_UNPROVEN');
  if(identity.recordset[0].Identity!==1||getCurrentDbTarget()!=='local')return unavailable('LOCAL_IDENTITY_UNPROVEN');
  const grant=await tx.request().input('user',sql.Int,actor.userId).input('tenant',sql.UniqueIdentifier,tenant).input('membership',sql.UniqueIdentifier,actor.membershipId!)
   .input('at',sql.DateTime2,branchNow()).query<{Allowed:number}>(`SELECT CASE WHEN
    (SELECT COUNT_BIG(*) FROM dbo.TenantMembership m WITH(HOLDLOCK) JOIN dbo.Tenant t WITH(HOLDLOCK) ON t.TenantId=m.TenantId
     WHERE m.LegacyUserId=@user AND m.TenantId=@tenant AND m.MembershipId=@membership AND t.Status=N'active')=1
    AND (SELECT COUNT_BIG(*) FROM dbo.TblUserBranchAccess a WITH(HOLDLOCK) JOIN dbo.TblBranch b WITH(HOLDLOCK) ON b.BranchID=a.BranchID
      JOIN dbo.Location l WITH(HOLDLOCK) ON l.LegacyBranchId=b.BranchID AND l.Status=N'active' AND l.TenantId=@tenant
      WHERE a.UserID=@user AND a.IsActive=1 AND a.CanViewReports=1 AND a.ValidFrom<=@at AND (a.ValidTo IS NULL OR a.ValidTo>@at)
       AND b.IsActive=1 AND b.BranchID IN(1,3))=2
    AND (SELECT COUNT(DISTINCT a.BranchID) FROM dbo.TblUserBranchAccess a WITH(HOLDLOCK) JOIN dbo.TblBranch b WITH(HOLDLOCK) ON b.BranchID=a.BranchID
      JOIN dbo.Location l WITH(HOLDLOCK) ON l.LegacyBranchId=b.BranchID AND l.Status=N'active' AND l.TenantId=@tenant
      WHERE a.UserID=@user AND a.IsActive=1 AND a.CanViewReports=1 AND a.ValidFrom<=@at AND (a.ValidTo IS NULL OR a.ValidTo>@at)
       AND b.IsActive=1 AND b.BranchID IN(1,3))=2 THEN 1 ELSE 0 END Allowed`);
  if(grant.recordset.length!==1||grant.recordset[0].Allowed!==1){output={denied:true};}
  else if(Date.now()-started<=MAX_MS){sourceReadStarted=true;output={denied:false,report:fixedAggregate(await readScopedClaimsReconciliationInTx(tx,tenant,started+MAX_MS))};}
 }catch(error){output=unavailable(sourceReadStarted?'SOURCE_EVIDENCE_UNPROVEN':reconciliationFailureReason(error,started+MAX_MS));}
 finally{
   if(bounded)try{await tx.request().batch('SET LOCK_TIMEOUT -1');const check=await tx.request().query<{LockTimeout:number}>('SELECT @@LOCK_TIMEOUT AS LockTimeout');if(check.recordset.length!==1||check.recordset[0].LockTimeout!==-1)output=unavailable(sourceReadStarted?'SOURCE_EVIDENCE_UNPROVEN':'TRANSACTION_UNPROVEN');}catch{output=unavailable(sourceReadStarted?'SOURCE_EVIDENCE_UNPROVEN':'TRANSACTION_UNPROVEN');}
   if(begun)try{await tx.rollback();}catch{output=unavailable(sourceReadStarted?'SOURCE_EVIDENCE_UNPROVEN':'TRANSACTION_UNPROVEN');}
 }
 if(getCurrentDbTarget()!=='local')return unavailable('LOCAL_IDENTITY_UNPROVEN');
 return Date.now()-started<=MAX_MS?output:unavailable(sourceReadStarted?'SOURCE_EVIDENCE_UNPROVEN':'BUDGET_EXCEEDED');
}
