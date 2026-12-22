import {DraftError,type DraftRules} from './programDraftContract';
export type LifecycleAction='APPROVE'|'PAUSE'|'RESUME'|'END';
export type LifecycleState='APPROVED'|'PAUSED'|'ENDED';
export type LifecycleEvent={revision:number;programVersion:number;state:LifecycleState};
export type LifecycleCommand={programId:string;expectedRevision:number;programVersion:number;action:LifecycleAction};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseProgramId(raw:unknown):string{
 if(typeof raw!=='string'||!uuid.test(raw))throw new DraftError('INVALID_PROGRAM_ID',400);
 return raw.toLowerCase();
}
export function parseLifecycleCommand(raw:unknown):LifecycleCommand{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new DraftError('INVALID_LIFECYCLE',400);
 const v=raw as Record<string,unknown>;
 if(Object.keys(v).length!==4||!['programId','expectedRevision','programVersion','action'].every(k=>Object.prototype.hasOwnProperty.call(v,k))||
   typeof v.expectedRevision!=='number'||!Number.isSafeInteger(v.expectedRevision)||v.expectedRevision<0||v.expectedRevision>=1000000||
   typeof v.programVersion!=='number'||!Number.isSafeInteger(v.programVersion)||v.programVersion<1||v.programVersion>10000||
   typeof v.action!=='string'||!['APPROVE','PAUSE','RESUME','END'].includes(v.action))throw new DraftError('INVALID_LIFECYCLE',400);
 return {programId:parseProgramId(v.programId),expectedRevision:v.expectedRevision,programVersion:v.programVersion,action:v.action as LifecycleAction};
}
/** Administrative state only. No event is permission to issue or redeem rewards. */
export function nextLifecycleEvent(current:LifecycleEvent|null,latestDraftVersion:number,command:LifecycleCommand):LifecycleEvent{
 if(command.expectedRevision!==(current?.revision??0))throw new DraftError('LIFECYCLE_CONFLICT',409);
 if(current?.state==='ENDED')throw new DraftError('PROGRAM_ENDED',409);
 let state:LifecycleState;
 if(command.action==='APPROVE'){
  if(command.programVersion!==latestDraftVersion||current&&command.programVersion<=current.programVersion)
   throw new DraftError('VERSION_CONFLICT',409);
  state='APPROVED';
 }else{
  if(!current||current.programVersion!==command.programVersion)throw new DraftError('LIFECYCLE_CONFLICT',409);
  if(command.action==='PAUSE'&&current.state==='APPROVED')state='PAUSED';
  else if(command.action==='RESUME'&&current.state==='PAUSED')state='APPROVED';
  else if(command.action==='END')state='ENDED';
  else throw new DraftError('INVALID_TRANSITION',409);
 }
 return {revision:command.expectedRevision+1,programVersion:command.programVersion,state};
}
/** Derived from the stored version's UTC window, without a recurring worker. */
export function administrativePhase(event:LifecycleEvent|null,rules:DraftRules|null,nowMs:number):
 'DRAFT'|'SCHEDULED'|'IN_WINDOW'|'EXPIRED'|'PAUSED'|'ENDED'{
 if(!event)return 'DRAFT';
 if(event.state==='ENDED')return 'ENDED';
 if(event.state==='PAUSED')return 'PAUSED';
 if(!rules||!Number.isFinite(nowMs))throw new DraftError('INVALID_LIFECYCLE',400);
 if(rules.endsAtUtc!==null&&nowMs>=Date.parse(rules.endsAtUtc))return 'EXPIRED';
 if(rules.startsAtUtc!==null&&nowMs<Date.parse(rules.startsAtUtc))return 'SCHEDULED';
 return 'IN_WINDOW';
}
