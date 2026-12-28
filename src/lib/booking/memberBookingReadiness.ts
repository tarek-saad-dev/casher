import 'server-only';
import {getCurrentDbTarget,getDbConnectionInfo,getPool,sql} from '@/lib/db';
import {cutClubTenant} from '@/lib/cut-club/memberOtp';
import {assertInstalledMemberCancellationSchema,memberCancellationCapabilityEnabled} from '@/lib/booking/memberBookingCancellationGuard';
import {resolveBookingSlotClaimsMode} from '@/lib/booking/claims/BookingSlotClaimFlags';
import {getPlan,getTenantSubscription} from '@/platform/commercial/planRepository';
import {evaluateSubscription} from '@/platform/commercial/subscriptionLifecycle';
import {installedAppCodes,listTenantApps} from '@/platform/apps/tenantApps';

type ReadinessFlags={
  localTarget:boolean;localSqlServer:boolean;databaseIdentityMatches:boolean;principalIdentityMatches:boolean;metadataVisible:boolean;
  cutAuthConfigured:boolean;cutTenantMapped:boolean;cutCanonicalBranches:boolean;bookingEntitled:boolean;
  cancellationEnabled:boolean;rescheduleEnabled:boolean;slotClaimsEnforced:boolean;
  cancellationSchemaReady:boolean;rescheduleSchemaReady:boolean;
  cancellationActivationReady:boolean;rescheduleActivationReady:boolean;
  cancellationActiveReady:boolean;rescheduleActiveReady:boolean;
};
export type MemberBookingReadiness=Readonly<{ok:true;version:1}&ReadinessFlags>;
const trueBit=(v:unknown)=>v===1||v===true;
const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
const explicitLocalDb=()=>process.env.LOCAL_DB_NAME||process.env.DB_DATABASE||process.env.DB_NAME||'';
const explicitLocalLogin=()=>process.env.LOCAL_DB_USER||process.env.DB_USER||'';

function resetDatabaseReadiness(r:ReadinessFlags){
  r.localSqlServer=false;r.databaseIdentityMatches=false;r.principalIdentityMatches=false;r.metadataVisible=false;
  r.cutTenantMapped=false;r.cutCanonicalBranches=false;r.bookingEntitled=false;r.cancellationSchemaReady=false;r.rescheduleSchemaReady=false;
}

export async function readMemberBookingReadiness():Promise<MemberBookingReadiness>{
  const r:ReadinessFlags={
    localTarget:false,localSqlServer:false,databaseIdentityMatches:false,principalIdentityMatches:false,metadataVisible:false,
    cutAuthConfigured:false,cutTenantMapped:false,cutCanonicalBranches:false,bookingEntitled:false,
    cancellationEnabled:memberCancellationCapabilityEnabled(),
    rescheduleEnabled:process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED==='true',
    slotClaimsEnforced:resolveBookingSlotClaimsMode()==='enforce',
    cancellationSchemaReady:false,rescheduleSchemaReady:false,cancellationActivationReady:false,rescheduleActivationReady:false,
    cancellationActiveReady:false,rescheduleActiveReady:false,
  };
  let tenantId:string|null=null;
  try{tenantId=cutClubTenant();r.cutAuthConfigured=true;}catch{/* disabled or invalid config */}
  try{
    r.localTarget=getCurrentDbTarget()==='local';
    if(r.localTarget){
      // Never open a cloud pool: getPool chooses its target synchronously before
      // its first await. Keep all subsequent reads on that exact returned pool.
      const config=getDbConnectionInfo(),expectedDb=explicitLocalDb(),expectedLogin=explicitLocalLogin();
      if(config.target==='local'&&expectedDb&&expectedLogin&&typeof config.local.database==='string'&&same(config.local.database,expectedDb)&&getCurrentDbTarget()==='local'){
        const db=await getPool();
        if(getCurrentDbTarget()==='local'){
          const id=await db.request().input('expectedDb',sql.NVarChar(128),expectedDb)
            .input('expectedLogin',sql.NVarChar(128),expectedLogin).query<{
              LocalSqlServer:number|boolean;DatabaseIdentityMatches:number|boolean;PrincipalIdentityMatches:number|boolean;MetadataVisible:number|boolean;
            }>(`
              SELECT CASE WHEN CONVERT(int,SERVERPROPERTY('EngineEdition')) IN(2,3,4) THEN 1 ELSE 0 END AS LocalSqlServer,
                CASE WHEN LOWER(DB_NAME())=LOWER(@expectedDb) THEN 1 ELSE 0 END AS DatabaseIdentityMatches,
                CASE WHEN LOWER(SUSER_SNAME())=LOWER(@expectedLogin)
                      AND LOWER(ORIGINAL_LOGIN())=LOWER(@expectedLogin) AND USER_NAME() IS NOT NULL THEN 1 ELSE 0 END AS PrincipalIdentityMatches,
                CASE WHEN OBJECT_ID(N'dbo.Bookings',N'U') IS NOT NULL AND COL_LENGTH(N'dbo.Bookings',N'BookingID') IS NOT NULL
                  AND COL_LENGTH(N'dbo.Tenant',N'TenantId') IS NOT NULL AND COL_LENGTH(N'dbo.Tenant',N'Code') IS NOT NULL
                  AND COL_LENGTH(N'dbo.Location',N'LegacyBranchId') IS NOT NULL AND COL_LENGTH(N'dbo.TblBranch',N'BranchID') IS NOT NULL
                  AND COL_LENGTH(N'dbo.TblBranch',N'BranchCode') IS NOT NULL AND COL_LENGTH(N'dbo.TblBranch',N'IsActive') IS NOT NULL
                  AND COL_LENGTH(N'dbo.TenantSubscription',N'TenantId') IS NOT NULL AND COL_LENGTH(N'dbo.TenantAppEntitlement',N'TenantId') IS NOT NULL
                  AND COL_LENGTH(N'dbo.SaaSPlan',N'PlanCode') IS NOT NULL
                  AND EXISTS(SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.Bookings',N'U') AND name=N'BookingID')
                  THEN 1 ELSE 0 END AS MetadataVisible
            `);
          if(id.recordset.length===1){
            const v=id.recordset[0];r.localSqlServer=trueBit(v.LocalSqlServer);r.databaseIdentityMatches=trueBit(v.DatabaseIdentityMatches);
            r.principalIdentityMatches=trueBit(v.PrincipalIdentityMatches);r.metadataVisible=trueBit(v.MetadataVisible);
          }
          if(r.localSqlServer&&r.databaseIdentityMatches&&r.principalIdentityMatches&&r.metadataVisible&&getCurrentDbTarget()==='local'){
            // Same pool, no second getPool call or cached schema shortcut.
            try{await assertInstalledMemberCancellationSchema(db);r.cancellationSchemaReady=true;}catch{/* missing/hidden metadata */}
            if(tenantId && process.env.CUT_CLUB_AUTH_TENANT_CODE){
              try{
                const mapped=await db.request().input('tenantId',sql.UniqueIdentifier,tenantId)
                  .input('tenantCode',sql.NVarChar(64),process.env.CUT_CLUB_AUTH_TENANT_CODE.trim()).query<{CutTenantMapped:number|boolean;CutCanonicalBranches:number|boolean}>(`
                  SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.Tenant t WHERE t.TenantId=@tenantId AND t.Code=@tenantCode AND t.Status=N'active')
                    AND (SELECT COUNT(*) FROM dbo.Tenant WHERE Code=@tenantCode AND Status=N'active')=1
                    AND EXISTS(SELECT 1 FROM dbo.Location l JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId
                      WHERE l.TenantId=@tenantId AND l.Status=N'active' AND b.IsActive=1)
                    AND NOT EXISTS(SELECT 1 FROM dbo.Location l WHERE l.TenantId=@tenantId AND l.Status=N'active' AND l.LegacyBranchId IS NOT NULL
                      AND (SELECT COUNT(*) FROM dbo.Location dup WHERE dup.LegacyBranchId=l.LegacyBranchId AND dup.Status=N'active')<>1)
                    THEN 1 ELSE 0 END AS CutTenantMapped,
                    CASE WHEN (SELECT COUNT(*) FROM dbo.Location WHERE TenantId=@tenantId AND Status=N'active')=2
                      AND (SELECT COUNT(*) FROM dbo.Location l JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId
                        WHERE l.TenantId=@tenantId AND l.Status=N'active' AND b.IsActive=1 AND
                         ((b.BranchID=1 AND UPPER(b.BranchCode)=N'GLEEM') OR (b.BranchID=3 AND UPPER(b.BranchCode)=N'CAMP_CAESAR')))=2
                      AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.TenantId=@tenantId AND l.Status=N'active' AND l.LegacyBranchId=1)
                      AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.TenantId=@tenantId AND l.Status=N'active' AND l.LegacyBranchId=3)
                      AND (SELECT COUNT(*) FROM dbo.Location WHERE LegacyBranchId=1 AND Status=N'active')=1
                      AND (SELECT COUNT(*) FROM dbo.Location WHERE LegacyBranchId=3 AND Status=N'active')=1
                    THEN 1 ELSE 0 END AS CutCanonicalBranches
                  `);
                r.cutTenantMapped=mapped.recordset.length===1&&trueBit(mapped.recordset[0].CutTenantMapped);
                r.cutCanonicalBranches=r.cutTenantMapped&&trueBit(mapped.recordset[0].CutCanonicalBranches);
                if(r.cutTenantMapped){
                  // Canonical pure commercial evaluator over fresh rows, bypassing the gate memo.
                  const subscription=await getTenantSubscription(db,tenantId),plan=subscription?await getPlan(db,subscription.planCode):null;
                  const apps=await listTenantApps(tenantId,{executor:db});
                  r.bookingEntitled=evaluateSubscription(subscription,plan,new Date()).allowed && installedAppCodes(apps).includes('booking');
                }
              }catch{/* metadata, mapping or entitlement uncertainty is not readiness */}
            }
          }
        }
      }
    }
    if(getCurrentDbTarget()!=='local'){
      r.localTarget=false;resetDatabaseReadiness(r);
    }
  }catch{/* never return raw errors, values or credentials */}
  r.cancellationActivationReady=r.localTarget&&r.localSqlServer&&r.databaseIdentityMatches&&r.principalIdentityMatches&&r.metadataVisible&&
    r.cutAuthConfigured&&r.cutTenantMapped&&r.cutCanonicalBranches&&r.bookingEntitled&&r.cancellationSchemaReady;
  r.cancellationActiveReady=r.cancellationActivationReady&&r.cancellationEnabled;
  // Reschedule source/metadata variant is not yet accepted. Explicitly false, even with flags configured.
  return {ok:true,version:1,...r};
}
