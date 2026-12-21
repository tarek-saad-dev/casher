import 'server-only';
import {randomUUID} from 'node:crypto';
import type {Transaction} from 'mssql';
import {getPool,sql} from '@/lib/db';
import {DraftError,parseDraftSave,type DraftSave} from './programDraftContract';

export function draftManagementEnabled(){return process.env.REFERRAL_PROGRAM_DRAFTS_ENABLED==='true';}

export async function listReferralDrafts(tenantId:string){
  const pool=await getPool();
  const result=await pool.request().input('tenant',sql.UniqueIdentifier,tenantId).query(`
    SELECT TOP(101) d.ProgramId,d.Version,d.Name,d.RulesJson,d.CreatedAtUtc
    FROM dbo.ReferralProgramDraftVersion d
    WHERE d.TenantId=@tenant AND NOT EXISTS (
      SELECT 1 FROM dbo.ReferralProgramDraftVersion n
      WHERE n.TenantId=d.TenantId AND n.ProgramId=d.ProgramId AND n.Version>d.Version
    )
    ORDER BY d.CreatedAtUtc DESC,d.ProgramId;
  `);
  return {hasMore:result.recordset.length>100,rows:result.recordset.slice(0,100).map((r:{ProgramId:unknown;Version:unknown;Name:string;RulesJson:string;CreatedAtUtc:Date})=>({
    programId:String(r.ProgramId).toLowerCase(),version:Number(r.Version),name:String(r.Name),
    rules:parseDraftSave({programId:String(r.ProgramId).toLowerCase(),expectedVersion:1,name:r.Name,rules:JSON.parse(r.RulesJson)}).rules,
    createdAtUtc:r.CreatedAtUtc,
  }))};
}

/** Draft scope validation is not proof of invoice eligibility. Recheck at publication and sale. */
export async function assertOwnedDraftScope(tx:Transaction,tenantId:string,draft:DraftSave){
  for(const scope of [
    {ids:draft.rules.branchIds,table:'dbo.Location',column:'LegacyBranchId',predicate:"Status=N'active'"},
    {ids:draft.rules.serviceIds,table:'dbo.TblPro',column:'ProID',predicate:'ISNULL(isDeleted,0)=0 AND SPrice1>0'},
  ]){
    if(!scope.ids.length)continue;
    const request=new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId);
    const params=scope.ids.map((id,i)=>{request.input('scope'+i,sql.Int,id);return '@scope'+i;});
    const result=await request.query(`SELECT ${scope.column} AS id FROM ${scope.table} WITH(HOLDLOCK)
      WHERE TenantId=@tenant AND ${scope.predicate} AND ${scope.column} IN (${params.join(',')});`);
    const found=new Set(result.recordset.map(r=>Number(r.id)));
    if(scope.ids.some(id=>!found.has(id)))throw new DraftError('INVALID_SCOPE',400);
  }
}

/** Only current tenant-owned active branches and priced catalog items. No schema writes. */
export async function listReferralDraftScope(tenantId:string){
  const pool=await getPool();
  const [branches,services]=await Promise.all([
    pool.request().input('tenant',sql.UniqueIdentifier,tenantId).query(`
      SELECT TOP(201) LegacyBranchId AS id,BranchCode AS name
      FROM dbo.Location WHERE TenantId=@tenant AND Status=N'active'
      ORDER BY BranchCode,LegacyBranchId;`),
    pool.request().input('tenant',sql.UniqueIdentifier,tenantId).query(`
      SELECT TOP(501) ProID AS id,ProName AS name FROM dbo.TblPro
      WHERE TenantId=@tenant AND ISNULL(isDeleted,0)=0 AND SPrice1>0 ORDER BY ProName,ProID;`),
  ]);
  const map=(r:{id:unknown;name:unknown})=>({id:Number(r.id),name:String(r.name??'').trim()||String(r.id)});
  return {branches:branches.recordset.slice(0,200).map(map),services:services.recordset.slice(0,500).map(map),
    truncated:branches.recordset.length>200||services.recordset.length>500};
}

/** Append-only drafts; serializable range lock + PK prevent lost updates. */
export async function saveReferralDraft(tenantId:string,actorId:number,input:DraftSave){
  if(!Number.isSafeInteger(actorId)||actorId<=0||actorId>2147483647)throw new DraftError('INVALID_ACTOR',403);
  const draft=parseDraftSave(input);
  const programId=draft.programId?.toLowerCase()??randomUUID();
  const tx=new sql.Transaction(await getPool());
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const current=await new sql.Request(tx)
      .input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId)
      .query(`SELECT TOP(1) Version FROM dbo.ReferralProgramDraftVersion WITH(UPDLOCK,HOLDLOCK)
        WHERE TenantId=@tenant AND ProgramId=@program ORDER BY Version DESC;`);
    const version=Number(current.recordset[0]?.Version??0);
    if(draft.programId&&version===0)throw new DraftError('DRAFT_NOT_FOUND',404);
    if(version!==draft.expectedVersion)throw new DraftError('VERSION_CONFLICT',409);
    await assertOwnedDraftScope(tx,tenantId,draft);
    await new sql.Request(tx)
      .input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId)
      .input('version',sql.Int,version+1).input('name',sql.NVarChar(120),draft.name)
      .input('rules',sql.NVarChar(sql.MAX),JSON.stringify(draft.rules)).input('actor',sql.Int,actorId)
      .query(`INSERT dbo.ReferralProgramDraftVersion(TenantId,ProgramId,Version,Name,RulesJson,CreatedByUserId)
        VALUES(@tenant,@program,@version,@name,@rules,@actor);`);
    await tx.commit();
    return {programId,version:version+1,name:draft.name,rules:draft.rules};
  }catch(error){await tx.rollback().catch(()=>null);throw error;}
}
