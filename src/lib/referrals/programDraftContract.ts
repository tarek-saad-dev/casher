import {assertReferralProgram,type ReferralProgramVersion} from './programRules';

export const MAX_DRAFT_BYTES=32768;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type DraftRules=Omit<ReferralProgramVersion,'tenantId'|'programId'|'version'|'enabled'>;
export type DraftSave={programId:string|null;expectedVersion:number;name:string;rules:DraftRules};
export class DraftError extends Error {
  constructor(readonly code:string,readonly status:number){super(code);}
}
function invalid():never{throw new DraftError('INVALID_DRAFT',400);}
function object(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))return invalid();
  return value as Record<string,unknown>;
}
function exact(o:Record<string,unknown>,keys:string[]){
  if(Object.keys(o).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(o,k)))invalid();
}
/** Untrusted JSON cannot supply tenant, actor, enabled state or a published revision. */
export function parseDraftSave(raw:unknown):DraftSave{
  const o=object(raw);
  exact(o,['programId','expectedVersion','name','rules']);
  if(o.programId!==null&&(typeof o.programId!=='string'||!uuid.test(o.programId)))invalid();
  if(typeof o.expectedVersion!=='number'||!Number.isSafeInteger(o.expectedVersion)||
    o.expectedVersion<0||o.expectedVersion>=10000||(o.programId===null)!==(o.expectedVersion===0))invalid();
  if(typeof o.name!=='string'||!o.name.trim()||o.name.trim().length>120)invalid();
  const rules=object(o.rules);
  const ruleKeys=['priority','startsAtUtc','endsAtUtc','timeZone','inviteeAudience','inactiveDays','referrerSegments','inviteeSegments','branchIds','serviceIds','minimumInvoiceMinor','friendDiscountBps','reward'];
  exact(rules,Object.prototype.hasOwnProperty.call(rules,'limits')?[...ruleKeys,'limits']:ruleKeys);
  const reward=object(rules.reward);
  if(reward.kind==='PER_REFERRAL')exact(reward,['kind','unit','amount']);
  else if(reward.kind==='MONTHLY_TIERS'){
    exact(reward,['kind','unit','tiers']);
    if(!Array.isArray(reward.tiers)||reward.tiers.length>100)invalid();
    for(const t of reward.tiers)exact(object(t),['count','total']);
  }else invalid();
  try{assertReferralProgram({...rules,tenantId:'validation',programId:'validation',version:1,enabled:false} as ReferralProgramVersion);}
  catch{return invalid();}
  if(JSON.stringify(rules).length>16000)invalid();
  return {programId:o.programId as string|null,expectedVersion:o.expectedVersion,name:o.name.trim(),rules:rules as DraftRules};
}
