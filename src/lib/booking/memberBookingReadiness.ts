import 'server-only';
import {CUT_GLEEM_BRANCH_SQL,CUT_CAMP_BRANCH_SQL} from '@/lib/booking/memberCutBranchScope';
import type {ConnectionPool} from 'mssql';
import {getCurrentDbTarget,getDbConnectionInfo,getPool,sql} from '@/lib/db';
import {cutClubTenant} from '@/lib/cut-club/memberOtp';
import {assertInstalledMemberCancellationSchema,memberCancellationCapabilityEnabled} from '@/lib/booking/memberBookingCancellationGuard';
import {assertMemberMoveInstalledSchema,readMemberMoveSchemaFacts,emptyMemberMoveSchemaFacts,type MemberMoveSchemaFacts} from '@/lib/booking/memberRescheduleInstalledSchema';
import {resolveBookingSlotClaimsMode} from '@/lib/booking/claims/BookingSlotClaimFlags';
import {getPlan,getTenantSubscription} from '@/platform/commercial/planRepository';
import {evaluateSubscription} from '@/platform/commercial/subscriptionLifecycle';
import {installedAppCodes,listTenantApps} from '@/platform/apps/tenantApps';

type ReadinessFlags={
  localTarget:boolean;localSqlServer:boolean;databaseIdentityMatches:boolean;principalIdentityMatches:boolean;metadataVisible:boolean;
  cutAuthConfigured:boolean;memberSessionSchemaReady:boolean;cutTenantMapped:boolean;cutCanonicalBranches:boolean;cutGleemMapped:boolean;cutCampMapped:boolean;cutCanonicalMappingsUnique:boolean;cutNoUnexpectedActiveMappings:boolean;cutCanonicalPairVerified:boolean;bookingEntitled:boolean;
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
  r.memberSessionSchemaReady=false;r.cutTenantMapped=false;r.cutCanonicalBranches=false;r.cutGleemMapped=false;r.cutCampMapped=false;r.cutCanonicalMappingsUnique=false;r.cutNoUnexpectedActiveMappings=false;r.cutCanonicalPairVerified=false;r.bookingEntitled=false;r.cancellationSchemaReady=false;r.rescheduleSchemaReady=false;
}

/** Exact signed session/device fields from reviewed member wallet and moderation schema.
 * Metadata only. No token/account/customer rows, renewal, DDL or grants.
 */
async function installedMemberSessionSchema(db:ConnectionPool):Promise<boolean>{
  const sqlResult=await db.request().query<{MemberSessionSchemaReady:number|boolean}>(`
    SELECT CASE WHEN NOT EXISTS(
      SELECT 1 FROM (VALUES
        (N'dbo.CutClubCustomerSession',N'TokenDigest',N'char',64,NULL,0),
        (N'dbo.CutClubCustomerSession',N'TenantId',N'uniqueidentifier',16,NULL,0),
        (N'dbo.CutClubCustomerSession',N'AccountID',N'uniqueidentifier',16,NULL,0),
        (N'dbo.CutClubCustomerSession',N'CreatedAtUtc',N'datetime2',NULL,3,0),
        (N'dbo.CutClubCustomerSession',N'ExpiresAtUtc',N'datetime2',NULL,3,0),
        (N'dbo.CutClubCustomerSession',N'RevokedAtUtc',N'datetime2',NULL,3,1),
        (N'dbo.CutClubMemberAccount',N'AccountID',N'uniqueidentifier',16,NULL,0),
        (N'dbo.CutClubMemberAccount',N'TenantId',N'uniqueidentifier',16,NULL,0),
        (N'dbo.CutClubMemberAccount',N'PhoneNormalized',N'nvarchar',40,NULL,0),
        (N'dbo.CutClubMemberAccount',N'LegacyClientID',N'int',4,NULL,1),
        (N'dbo.CutClubMemberAccount',N'LinkStatus',N'varchar',24,NULL,0),
        (N'dbo.CutClubMemberAccount',N'AccessStatus',N'varchar',16,NULL,0)
      ) expected(TableName,ColumnName,TypeName,MaxLength,Scale,Nullable)
      WHERE NOT EXISTS(
        SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id
        WHERE c.object_id=OBJECT_ID(expected.TableName,N'U') AND c.name=expected.ColumnName AND t.name=expected.TypeName
          AND (expected.MaxLength IS NULL OR c.max_length=expected.MaxLength)
          AND (expected.Scale IS NULL OR c.scale=expected.Scale) AND c.is_nullable=expected.Nullable
      )
    ) AND EXISTS(SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID(N'dbo.TblClient',N'U') AND c.name=N'ClientID' AND t.name=N'int')
      AND EXISTS(SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID(N'dbo.TblClient',N'U') AND c.name=N'TenantId' AND t.name=N'uniqueidentifier')
      AND EXISTS(SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID(N'dbo.TblClient',N'U') AND c.name=N'Mobile'
        AND ((t.name IN(N'nvarchar',N'nchar') AND (c.max_length=-1 OR c.max_length>=24)) OR (t.name IN(N'varchar',N'char') AND (c.max_length=-1 OR c.max_length>=12))))
      AND COL_LENGTH(N'dbo.Tenant',N'TenantId') IS NOT NULL AND COL_LENGTH(N'dbo.Tenant',N'Code') IS NOT NULL AND COL_LENGTH(N'dbo.Tenant',N'Status') IS NOT NULL
      AND NOT EXISTS(
        SELECT 1 FROM (VALUES (N'dbo.CutClubCustomerSession',N'TokenDigest'),(N'dbo.CutClubMemberAccount',N'AccountID')) expected(TableName,ColumnName)
        WHERE NOT EXISTS(
          SELECT 1 FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
          JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
          WHERE i.object_id=OBJECT_ID(expected.TableName,N'U') AND i.is_unique=1 AND i.is_disabled=0 AND i.has_filter=0
            AND ic.key_ordinal=1 AND c.name=expected.ColumnName
            AND NOT EXISTS(SELECT 1 FROM sys.index_columns other WHERE other.object_id=i.object_id AND other.index_id=i.index_id AND other.key_ordinal>1)
        )
      ) AND EXISTS(
        SELECT 1 FROM sys.indexes i
        JOIN sys.index_columns ic1 ON ic1.object_id=i.object_id AND ic1.index_id=i.index_id AND ic1.key_ordinal=1
        JOIN sys.columns c1 ON c1.object_id=ic1.object_id AND c1.column_id=ic1.column_id
        JOIN sys.index_columns ic2 ON ic2.object_id=i.object_id AND ic2.index_id=i.index_id AND ic2.key_ordinal=2
        JOIN sys.columns c2 ON c2.object_id=ic2.object_id AND c2.column_id=ic2.column_id
        WHERE i.object_id=OBJECT_ID(N'dbo.CutClubMemberAccount',N'U') AND i.is_unique=1 AND i.is_disabled=0 AND i.has_filter=0
          AND c1.name=N'TenantId' AND c2.name=N'PhoneNormalized'
          AND NOT EXISTS(SELECT 1 FROM sys.index_columns other WHERE other.object_id=i.object_id AND other.index_id=i.index_id AND other.key_ordinal>2)
      ) THEN 1 ELSE 0 END AS MemberSessionSchemaReady
  `);
  return sqlResult.recordset.length===1&&trueBit(sqlResult.recordset[0].MemberSessionSchemaReady);
}

async function readMemberBookingReadinessInternal(probeRescheduleSchema:boolean,onFacts?:(facts:MemberMoveSchemaFacts)=>void,onManagerScope?:(db:ConnectionPool,tenant:string,expectedDb:string,expectedLogin:string)=>Promise<void>):Promise<MemberBookingReadiness>{
  const r:ReadinessFlags={
    localTarget:false,localSqlServer:false,databaseIdentityMatches:false,principalIdentityMatches:false,metadataVisible:false,
    cutAuthConfigured:false,memberSessionSchemaReady:false,cutTenantMapped:false,cutCanonicalBranches:false,cutGleemMapped:false,cutCampMapped:false,cutCanonicalMappingsUnique:false,cutNoUnexpectedActiveMappings:false,cutCanonicalPairVerified:false,bookingEntitled:false,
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
            try{r.memberSessionSchemaReady=await installedMemberSessionSchema(db);}catch{/* inaccessible member metadata */}
            try{await assertInstalledMemberCancellationSchema(db);r.cancellationSchemaReady=true;}catch{/* missing/hidden metadata */}
            if(tenantId && process.env.CUT_CLUB_AUTH_TENANT_CODE){
              try{
                const mapped=await db.request().input('tenantId',sql.UniqueIdentifier,tenantId)
                  .input('tenantCode',sql.NVarChar(64),process.env.CUT_CLUB_AUTH_TENANT_CODE.trim()).query<{CutTenantMapped:number|boolean;CutGleemMapped:number|boolean;CutCampMapped:number|boolean;CutCanonicalMappingsUnique:number|boolean;CutNoUnexpectedActiveMappings:number|boolean}>(`
                  SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.Tenant t WHERE t.TenantId=@tenantId AND t.Code=@tenantCode AND t.Status=N'active')
                    AND (SELECT COUNT(*) FROM dbo.Tenant WHERE Code=@tenantCode AND Status=N'active')=1
                    AND EXISTS(SELECT 1 FROM dbo.Location l JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId
                      WHERE l.TenantId=@tenantId AND l.Status=N'active' AND b.IsActive=1)
                    AND NOT EXISTS(SELECT 1 FROM dbo.Location l WHERE l.TenantId=@tenantId AND l.Status=N'active' AND l.LegacyBranchId IS NOT NULL
                      AND (SELECT COUNT(*) FROM dbo.Location dup WHERE dup.LegacyBranchId=l.LegacyBranchId AND dup.Status=N'active')<>1)
                    THEN 1 ELSE 0 END AS CutTenantMapped,
                    CASE WHEN (SELECT COUNT(*) FROM dbo.Location l JOIN dbo.TblBranch br ON br.BranchID=l.LegacyBranchId
                      WHERE l.TenantId=@tenantId AND l.Status=N'active' AND ${CUT_GLEEM_BRANCH_SQL})=1 THEN 1 ELSE 0 END AS CutGleemMapped,
                    CASE WHEN (SELECT COUNT(*) FROM dbo.Location l JOIN dbo.TblBranch br ON br.BranchID=l.LegacyBranchId
                      WHERE l.TenantId=@tenantId AND l.Status=N'active' AND ${CUT_CAMP_BRANCH_SQL})=1 THEN 1 ELSE 0 END AS CutCampMapped,
                    CASE WHEN (SELECT COUNT(*) FROM dbo.Location WHERE LegacyBranchId=1 AND Status=N'active')=1
                      AND (SELECT COUNT(*) FROM dbo.Location WHERE LegacyBranchId=3 AND Status=N'active')=1
                      THEN 1 ELSE 0 END AS CutCanonicalMappingsUnique,
                    CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.Location l WHERE l.TenantId=@tenantId AND l.Status=N'active'
                      AND (l.LegacyBranchId IS NULL OR l.LegacyBranchId NOT IN(1,3))) THEN 1 ELSE 0 END AS CutNoUnexpectedActiveMappings
                  `);
                r.cutTenantMapped=mapped.recordset.length===1&&trueBit(mapped.recordset[0].CutTenantMapped);
                if(mapped.recordset.length===1){const row=mapped.recordset[0];
                  r.cutGleemMapped=trueBit(row.CutGleemMapped);r.cutCampMapped=trueBit(row.CutCampMapped);
                  r.cutCanonicalMappingsUnique=trueBit(row.CutCanonicalMappingsUnique);r.cutNoUnexpectedActiveMappings=trueBit(row.CutNoUnexpectedActiveMappings);
                }
                r.cutCanonicalPairVerified=r.cutTenantMapped&&r.cutGleemMapped&&r.cutCampMapped&&r.cutCanonicalMappingsUnique;
                // Retain the strict historical aggregate for diagnostics. Extra active mappings
                // are safe only because signed cancellation itself is hard-scoped to the proved pair.
                r.cutCanonicalBranches=r.cutCanonicalPairVerified&&r.cutNoUnexpectedActiveMappings;
                if(r.cutTenantMapped){
                  // Canonical pure commercial evaluator over fresh rows, bypassing the gate memo.
                  const subscription=await getTenantSubscription(db,tenantId),plan=subscription?await getPlan(db,subscription.planCode):null;
                  const apps=await listTenantApps(tenantId,{executor:db});
                  r.bookingEntitled=evaluateSubscription(subscription,plan,new Date()).allowed && installedAppCodes(apps).includes('booking');
                }
              }catch{/* metadata, mapping or entitlement uncertainty is not readiness */}
            }
            // The separate signed metadata projection alone may check the installed
            // reschedule contract, using the same identity-proven local pool.
            // No writes, transaction creation, slot claims, or activation.
            if(probeRescheduleSchema && r.cutCanonicalPairVerified && r.bookingEntitled &&
              r.memberSessionSchemaReady && r.cutAuthConfigured && getCurrentDbTarget()==='local'){
              try{await assertMemberMoveInstalledSchema(db);r.rescheduleSchemaReady=true;}catch{/* incomplete or hidden installed metadata */}
              if(onManagerScope&&r.rescheduleSchemaReady&&tenantId&&getCurrentDbTarget()==='local'){
                try{await onManagerScope(db,tenantId,expectedDb,expectedLogin);}catch{/* incomplete manager read */}
              }
              if(onFacts && getCurrentDbTarget()==='local'){
                try{onFacts(await readMemberMoveSchemaFacts(db));}catch{/* facts unavailable; do not expose partial results */}
              }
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
    r.cutAuthConfigured&&r.memberSessionSchemaReady&&r.cutTenantMapped&&r.cutCanonicalPairVerified&&r.bookingEntitled&&r.cancellationSchemaReady;
  r.cancellationActiveReady=r.cancellationActivationReady&&r.cancellationEnabled;
  // Reschedule activation remains explicitly false even if installed metadata passes.
  // A separate scoped writer/claim coverage proof is required.
  return {ok:true,version:1,...r};
}

/** Preserve the existing cancellation projection's exact behavior. */
export function readMemberBookingReadiness(){return readMemberBookingReadinessInternal(false);}
/** Explicit fixed BFF-only metadata projection, not an activation gate. */
export function readMemberRescheduleMetadataReadiness(){return readMemberBookingReadinessInternal(true);}

/** Additional signed fixed guard facts, no operational readiness or schema values. */
export async function readMemberRescheduleSchemaFacts(){
  const holder:{value:MemberMoveSchemaFacts|null}={value:null};
  const r=await readMemberBookingReadinessInternal(true,facts=>{holder.value=facts;});
  const candidate=holder.value;
  const scope=r.localTarget&&r.localSqlServer&&r.databaseIdentityMatches&&r.principalIdentityMatches&&r.metadataVisible&&r.cutAuthConfigured&&r.cutCanonicalPairVerified&&r.memberSessionSchemaReady&&r.bookingEntitled;
  const metadataProbeComplete=scope&&candidate!==null&&Object.values(candidate).every(Boolean)===r.rescheduleSchemaReady;
  return {ok:true as const,version:1 as const,metadataProbeComplete,cancellationActiveReady:r.cancellationActiveReady,cutCanonicalPairVerified:r.cutCanonicalPairVerified,
    rescheduleSchemaReady:r.rescheduleSchemaReady,rescheduleActivationReady:false as const,rescheduleEnabled:r.rescheduleEnabled,slotClaimsEnforced:r.slotClaimsEnforced,
    ...(metadataProbeComplete&&candidate?candidate:emptyMemberMoveSchemaFacts())};
}

/** Signed-manager route only; generic BFF routes cannot request this projection. */
export async function readManagerScopedClaimsReconciliation(actor:import('./claims/managerScopedClaimsReconciliation').ManagerReconciliationActor):Promise<import('./claims/managerScopedClaimsReconciliation').ManagerReconciliationResult>{
  const {validReconciliationActor,emptyScopedManagerReport,readManagerReconciliationFromProvenPool}=await import('./claims/managerScopedClaimsReconciliation');
  const unavailable=(reason:import('./claims/scopedClaimsReconciliation').ReconciliationReason='READ_UNAVAILABLE')=>({denied:false as const,report:emptyScopedManagerReport(reason)});
  let tenant:string;try{tenant=cutClubTenant();}catch{return unavailable('CUT_SCOPE_UNPROVEN');}
  if(!validReconciliationActor(actor,tenant))return {denied:true};
  const result:{value:import('./claims/managerScopedClaimsReconciliation').ManagerReconciliationResult}={value:unavailable()};
  const r=await readMemberBookingReadinessInternal(true,undefined,async (db,scope,expectedDb,expectedLogin)=>{
    result.value=await readManagerReconciliationFromProvenPool(db,actor,scope,expectedDb,expectedLogin);
  });
  if(!r.localTarget||!r.localSqlServer||!r.databaseIdentityMatches||!r.principalIdentityMatches)return unavailable('LOCAL_IDENTITY_UNPROVEN');
  if(!r.metadataVisible)return unavailable('INSTALLED_SCHEMA_UNPROVEN');
  if(!r.cutAuthConfigured||!r.cutCanonicalPairVerified)return unavailable('CUT_SCOPE_UNPROVEN');
  if(!r.bookingEntitled||!r.memberSessionSchemaReady)return unavailable('ENTITLEMENT_OR_MEMBER_SCHEMA_UNPROVEN');
  if(!r.rescheduleSchemaReady)return unavailable('INSTALLED_SCHEMA_UNPROVEN');
  return result.value;
}
