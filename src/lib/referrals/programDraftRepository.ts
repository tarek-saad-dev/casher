import 'server-only';
import {randomUUID} from 'node:crypto';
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
  return {hasMore:result.recordset.length>100,rows:result.recordset.slice(0,100).map(r=>({
    programId:String(r.ProgramId),version:Number(r.Version),name:String(r.Name),
    rules:parseDraftSave({programId:String(r.ProgramId),expectedVersion:1,name:r.Name,rules:JSON.parse(r.RulesJson)}).rules,
    createdAtUtc:r.CreatedAtUtc,
  }))};
}

/** Append-only drafts; serializable range lock + PK prevent lost updates. */
export async function saveReferralDraft(tenantId:string,actorId:number,input:DraftSave){
  if(!Number.isSafeInteger(actorId)||actorId<=0||actorId>2147483647)throw new DraftError('INVALID_ACTOR',403);
  const draft=parseDraftSave(input);
  const programId=draft.programId??randomUUID();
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
