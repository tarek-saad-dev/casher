import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {parseProgramId} from './programLifecycle';
import {DraftError,parseDraftSave} from './programDraftContract';
import {countsAsNewInvitee,lapsedCutoff} from './referralLapsed';
import {parseReferralCheckoutRequest,priceReferralAtBasisPoints} from './referralCheckoutPolicy';
import {assertReferralCheckoutCatalogPrices} from './referralCatalogPriceGuard';
import {readCustomerSegmentSnapshot} from './programSegmentFixtureRepository';
import {matchCustomerSegments} from './programSegments';
import {selectReferralProgram,type ReferralProgramVersion,type ReferralEvaluationFacts} from './programRules';
import {readReferralProgramUsageDecision} from './programUsageFixtureRepository';

type Line={proId:number;sPrice:number;qty:number;bonus:number;discountPercent?:number|null;discountValue?:number|null};
const fail=(code:string,status=409):never=>{throw new DraftError(code,status);};
const id=(v:number)=>Number.isSafeInteger(v)&&v>0&&v<=2147483647;
/** Read-only, current-time, first-visit diagnostic selection.
 * No caller-supplied program ID, customer segment, reward progress, or clock.
 * This is NOT a quote reservation: a live writer must re-evaluate and bind
 * the selected immutable version under its own sale transaction before paying.
 * No automatic fallback after a winning program fails its budget.
 */
export type ReferralSelectionInput={tenantId:string;clientId:number;branchId:number;code:string;lines:Line[]};
export async function readReferralProgramSelection(tx:Transaction,input:ReferralSelectionInput){
 const tenantId=parseProgramId(input.tenantId),{clientId,branchId}=input;
 if(!id(clientId)||!id(branchId))fail('INVALID_SELECTION_INPUT',400);
 const code=parseReferralCheckoutRequest(input.code,clientId,true);
 if(!code)fail('INVALID_SELECTION_INPUT',400);
 const scope=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('branch',sql.Int,branchId)
  .input('code',sql.NVarChar(32),code).input('client',sql.Int,clientId).query(`
   SELECT c.ReferrerClientID,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.TblReferralVisitClaim WITH(HOLDLOCK)
       WHERE TenantId=@tenant AND ReferredClientID=@client) THEN 1 ELSE 0 END AS Claimed
   FROM dbo.TblReferralCustomerCode c WITH(HOLDLOCK)
   WHERE c.TenantId=@tenant AND c.Code=@code AND c.ActivatedAtUtc IS NOT NULL
    AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.TenantId=@tenant AND l.LegacyBranchId=@branch AND l.Status=N'active');`);
 const row=scope.recordset[0],referrerId=Number(row?.ReferrerClientID);
 if(scope.recordset.length!==1||!id(referrerId)||referrerId===clientId||Number(row.Claimed)!==0)fail('SELECTION_NOT_ELIGIBLE');
 // The campaign serviceIds scope is service-only, even for an unrestricted
 // list of services. Retail products must not inflate the eligible subtotal.
 await assertReferralCheckoutCatalogPrices(tx,tenantId,input.lines,{servicesOnly:true});
 const gross=priceReferralAtBasisPoints(input.lines,{},0);
 const invoiceMinor=Math.round(gross.subTotal*100);
 if(!Number.isSafeInteger(invoiceMinor)||invoiceMinor<1)fail('INVALID_SELECTION_INPUT',400);
 // All approved versions, not drafts or old lifecycle events. Bound the set:
 // never truncate the candidate set and accidentally select the wrong offer.
 const result=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).query(`
  SELECT TOP(101) e.ProgramId,e.Revision,e.ProgramVersion,d.Name,d.RulesJson
  FROM dbo.ReferralProgramLifecycleEvent e WITH(HOLDLOCK)
  JOIN dbo.ReferralProgramDraftVersion d WITH(HOLDLOCK) ON d.TenantId=e.TenantId AND d.ProgramId=e.ProgramId AND d.Version=e.ProgramVersion
  WHERE e.TenantId=@tenant AND e.State=N'APPROVED' AND NOT EXISTS(
   SELECT 1 FROM dbo.ReferralProgramLifecycleEvent n WITH(HOLDLOCK)
   WHERE n.TenantId=e.TenantId AND n.ProgramId=e.ProgramId AND n.Revision>e.Revision)
  ORDER BY e.ProgramId;`);
 if(result.recordset.length>100)fail('SELECTION_TOO_MANY_PROGRAMS');
 const now=new Date(),occurredAtUtc=now.toISOString();
 const revisions=new Map<string,number>();
 const programs:ReferralProgramVersion[]=[];
 for(const r of result.recordset){
  const programId=parseProgramId(r.ProgramId),version=Number(r.ProgramVersion),revision=Number(r.Revision);
  if(!Number.isSafeInteger(version)||version<1||version>10000||!Number.isSafeInteger(revision)||revision<1||revisions.has(programId))fail('INVALID_SELECTION_VERSION');
  const draft=parseDraftSave({programId,expectedVersion:Math.min(version,9999),name:r.Name,rules:JSON.parse(r.RulesJson)});
  if(draft.rules.startsAtUtc!==null&&Date.parse(draft.rules.startsAtUtc)>now.getTime()||
     draft.rules.endsAtUtc!==null&&Date.parse(draft.rules.endsAtUtc)<=now.getTime())continue;
  // Until reactivation semantics are available, never silently skip a
  // potentially competing unsupported program.
  if(draft.rules.inviteeAudience!=='NEW')fail('SELECTION_UNSUPPORTED_AUDIENCE');
  revisions.set(programId,revision);
  programs.push({...draft.rules,tenantId,programId,version,enabled:true});
 }
 const owner=await readCustomerSegmentSnapshot(tx,{tenantId,clientId:referrerId,keys:[]});
 const invitee=await readCustomerSegmentSnapshot(tx,{tenantId,clientId,keys:[],recentSince:lapsedCutoff(now)});
 // A customer away for 5 months counts as new (owner rule 2026-12-25).
 if(owner.facts.paidInvoiceCount===0||!countsAsNewInvitee(invitee.facts.paidInvoiceCount,invitee.recentPaidCount??invitee.facts.paidInvoiceCount))fail('SELECTION_NOT_ELIGIBLE');
 // Compute each requested key from the same two snapshots. Deduplicate and
 // enforce the existing facts contract instead of silently dropping keys.
 const matched=(keys:readonly string[],facts:typeof owner.facts)=>{
  const unique=[...new Set(keys)];
  if(unique.length>100)fail('SELECTION_TOO_MANY_SEGMENTS');
  return matchCustomerSegments(unique,facts);
 };
 const facts:ReferralEvaluationFacts={tenantId,occurredAtUtc,referrerId,inviteeId:clientId,
  referrerHasPaidVisit:true,inviteeHasPaidVisit:false,inviteeDaysSinceLastPaidVisit:null,codeActive:true,alreadyClaimed:false,
  branchId,serviceIds:[...new Set(input.lines.map(l=>l.proId))],invoiceMinor,
  referrerSegments:matched(programs.flatMap(p=>p.referrerSegments),owner.facts),
  inviteeSegments:matched(programs.flatMap(p=>p.inviteeSegments),invitee.facts)};
 const winner=selectReferralProgram(programs,facts);
 if(!winner)return {kind:'NO_MATCH' as const,financiallyEnabled:false as const};
 const decision=await readReferralProgramUsageDecision(tx,winner,facts);
 const identity={programId:winner.programId,version:winner.version,lifecycleRevision:revisions.get(winner.programId)!,financiallyEnabled:false as const};
 if(!decision.eligible||!decision.reward)return {...identity,kind:'BLOCKED' as const,reason:decision.reason};
 return {...identity,kind:'MATCH' as const,friendDiscountBps:winner.friendDiscountBps,
  pricing:priceReferralAtBasisPoints(input.lines,{},winner.friendDiscountBps),reward:decision.reward};
}

export async function previewDisposableReferralProgram(tx:Transaction,input:ReferralSelectionInput){
 await assertDisposableReferralTransaction(tx);
 return readReferralProgramSelection(tx,input);
}
