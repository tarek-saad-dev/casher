import 'server-only';
import {getPool,sql} from '@/lib/db';
import type {Transaction} from 'mssql';
import {DraftError,parseDraftSave} from './programDraftContract';
import {assertOwnedDraftScope,draftManagementEnabled} from './programDraftRepository';
import {parseReferralSegment} from './programSegments';
import {administrativePhase,nextLifecycleEvent,parseLifecycleCommand,parseProgramId,type LifecycleCommand,type LifecycleEvent} from './programLifecycle';

export function lifecycleManagementEnabled(){return draftManagementEnabled()&&process.env.REFERRAL_PROGRAM_LIFECYCLE_ENABLED==='true';}
function mapEvent(row:Record<string,unknown>|undefined):LifecycleEvent|null{
 if(!row)return null;
 if(!['APPROVED','PAUSED','ENDED'].includes(String(row.State)))throw Error('INVALID_STORED_LIFECYCLE');
 return {revision:Number(row.Revision),programVersion:Number(row.ProgramVersion),state:row.State as LifecycleEvent['state']};
}
async function lockDraft(tx:Transaction,tenantId:string,programId:string){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId).query(`
  SELECT TOP(1) Version FROM dbo.ReferralProgramDraftVersion WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantId=@tenant AND ProgramId=@program ORDER BY Version DESC;`);
 if(!r.recordset.length)throw new DraftError('DRAFT_NOT_FOUND',404);
 return Number(r.recordset[0].Version);
}
async function eventFor(tx:Transaction,tenantId:string,programId:string){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId).query(`
  SELECT TOP(1) Revision,ProgramVersion,State FROM dbo.ReferralProgramLifecycleEvent WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantId=@tenant AND ProgramId=@program ORDER BY Revision DESC;`);
 return mapEvent(r.recordset[0]);
}
async function draftFor(tx:Transaction,tenantId:string,programId:string,version:number){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId)
  .input('version',sql.Int,version).query(`SELECT Name,RulesJson FROM dbo.ReferralProgramDraftVersion
   WHERE TenantId=@tenant AND ProgramId=@program AND Version=@version;`);
 const row=r.recordset[0];
 if(!row)throw new DraftError('DRAFT_NOT_FOUND',404);
 return parseDraftSave({programId,expectedVersion:Math.min(version,9999),name:row.Name,rules:JSON.parse(row.RulesJson)});
}
async function withTx<T>(fn:(tx:Transaction)=>Promise<T>){
 const tx=new sql.Transaction(await getPool());
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{const result=await fn(tx);await tx.commit();return result;}
 catch(e){await tx.rollback().catch(()=>null);throw e;}
}
export async function readProgramLifecycle(tenantId:string,rawId:string){
 const programId=parseProgramId(rawId);
 return withTx(async tx=>{
  const latestDraftVersion=await lockDraft(tx,tenantId,programId);
  const event=await eventFor(tx,tenantId,programId);
  const draft=event?await draftFor(tx,tenantId,programId,event.programVersion):null;
  return {programId,latestDraftVersion,event,phase:administrativePhase(event,draft?.rules??null,Date.now()),financiallyEnabled:false as const};
 });
}
export async function changeProgramLifecycle(tenantId:string,actorId:number,raw:LifecycleCommand){
 if(!Number.isSafeInteger(actorId)||actorId<1||actorId>2147483647)throw new DraftError('INVALID_ACTOR',403);
 const command=parseLifecycleCommand(raw),programId=command.programId;
 return withTx(async tx=>{
  // Same lock ordering as draft save; no race between approval and latest draft changes.
  const latestDraftVersion=await lockDraft(tx,tenantId,programId);
  const current=await eventFor(tx,tenantId,programId);
  const event=nextLifecycleEvent(current,latestDraftVersion,command);
  const draft=await draftFor(tx,tenantId,programId,event.programVersion);
  if(command.action==='APPROVE'||command.action==='RESUME'){
   try{for(const key of [...draft.rules.referrerSegments,...draft.rules.inviteeSegments])parseReferralSegment(key);}
   catch{throw new DraftError('UNSUPPORTED_REFERRAL_SEGMENT',400);}
   await assertOwnedDraftScope(tx,tenantId,draft);
   if(draft.rules.endsAtUtc!==null&&Date.parse(draft.rules.endsAtUtc)<=Date.now())throw new DraftError('PROGRAM_EXPIRED',409);
  }
  await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,programId)
   .input('revision',sql.Int,event.revision).input('version',sql.Int,event.programVersion)
   .input('action',sql.NVarChar(16),command.action).input('state',sql.NVarChar(16),event.state)
   .input('actor',sql.Int,actorId).query(`
    INSERT dbo.ReferralProgramLifecycleEvent(TenantId,ProgramId,Revision,ProgramVersion,Action,State,ActorUserId)
    VALUES(@tenant,@program,@revision,@version,@action,@state,@actor);`);
  return {programId,latestDraftVersion,event,phase:administrativePhase(event,draft.rules,Date.now()),financiallyEnabled:false as const};
 });
}
