import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {parseProgramId,administrativePhase,type LifecycleEvent} from './programLifecycle';
import {parseDraftSave,DraftError} from './programDraftContract';
import {referralMonthKey,type ReferralProgramVersion} from './programRules';
import {projectMonthlyChallenge} from './programChallengeProgress';

const invalid=(code:string):never=>{throw new DraftError(code,409);};
const integer=(v:unknown):number=>{
 if(v==null||!Number.isSafeInteger(Number(v))||Number(v)<0)invalid('CHALLENGE_LEDGER_INVALID');
 return Number(v);
};
/** Disposable SQL read model only. Explicit program and clock are fixture inputs,
 * not a member-facing API contract. Reads current lifecycle, never historical
 * lifecycle as-of; gross month allocations are not spendable wallet balance. */
export async function readDisposableMonthlyChallenge(tx:Transaction,input:{tenantId:string;clientId:number;programId:string;asOfUtc:string}){
 await assertDisposableReferralTransaction(tx);
 const tenantId=parseProgramId(input.tenantId),programId=parseProgramId(input.programId);
 const clientId=input.clientId;
 if(!Number.isSafeInteger(clientId)||clientId<1||clientId>2147483647)invalid('CHALLENGE_OWNER_INVALID');
 const request=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId)
  .input('program',sql.UniqueIdentifier,programId).input('client',sql.Int,clientId);
 const selected=await request().query(`
  SELECT TOP(1) e.Revision,e.ProgramVersion,e.State,d.Name,d.RulesJson
  FROM dbo.ReferralProgramLifecycleEvent e WITH(HOLDLOCK)
  JOIN dbo.ReferralProgramDraftVersion d WITH(HOLDLOCK)
   ON d.TenantId=e.TenantId AND d.ProgramId=e.ProgramId AND d.Version=e.ProgramVersion
  WHERE e.TenantId=@tenant AND e.ProgramId=@program AND EXISTS(
   SELECT 1 FROM dbo.TblClient c WITH(HOLDLOCK) WHERE c.TenantId=@tenant AND c.ClientID=@client)
  ORDER BY e.Revision DESC;`);
 if(selected.recordset.length!==1)invalid('CHALLENGE_NOT_FOUND');
 const row=selected.recordset[0],version=integer(row.ProgramVersion),revision=integer(row.Revision);
 const state=String(row.State);
 if(version<1||version>10000||revision<1||!['APPROVED','PAUSED','ENDED'].includes(state))invalid('CHALLENGE_LEDGER_INVALID');
 const draft=parseDraftSave({programId,expectedVersion:Math.min(version,9999),name:row.Name,rules:JSON.parse(row.RulesJson)});
 const program:ReferralProgramVersion={...draft.rules,tenantId,programId,version,enabled:state==='APPROVED'};
 if(program.reward.kind!=='MONTHLY_TIERS')invalid('CHALLENGE_NOT_MONTHLY');
 const monthKey=referralMonthKey(input.asOfUtc,program.timeZone);
 const result=await request().input('month',sql.Char(7),monthKey).input('version',sql.Int,version)
 .input('unit',sql.NVarChar(16),program.reward.unit).query(`
  SELECT COUNT_BIG(*) AS Claims,COALESCE(SUM(a.AwardUnits),0) AS Awarded,
   COALESCE(SUM(CONVERT(bigint,CASE WHEN a.ProgramVersion<>@version OR a.RewardUnit<>@unit THEN 1 ELSE 0 END)),0) AS Mixed,
   COALESCE(SUM(CONVERT(bigint,CASE WHEN c.Status=N'REVERSED' THEN 1 ELSE 0 END)),0) AS Reversed,
   COALESCE(SUM(CONVERT(bigint,CASE WHEN c.ClaimID IS NULL OR c.Status NOT IN(N'APPLIED',N'REVERSED')
    OR c.FirstPaidInvID IS NULL OR c.FirstPaidInvID<>a.InvoiceID OR c.FirstPaidInvType IS NULL OR c.FirstPaidInvType<>N'مبيعات'
    THEN 1 ELSE 0 END)),0) AS InvalidClaims
  FROM dbo.ReferralProgramAllocation a WITH(HOLDLOCK)
  LEFT JOIN dbo.TblReferralVisitClaim c WITH(HOLDLOCK)
    ON c.TenantId=a.TenantId AND c.ClaimID=a.ClaimID AND c.ReferrerClientID=a.ReferrerClientID
  WHERE a.TenantId=@tenant AND a.ProgramId=@program AND a.ReferrerClientID=@client AND a.MonthKey=@month;`);
 const totals=result.recordset[0];
 if(result.recordset.length!==1||integer(totals.InvalidClaims)!==0)invalid('CHALLENGE_LEDGER_INVALID');
 if(integer(totals.Mixed)!==0)invalid('CHALLENGE_MIXED_VERSION_MONTH');
 const qualifyingCount=integer(totals.Claims),alreadyAwarded=integer(totals.Awarded),reversedClaims=integer(totals.Reversed);
 if(reversedClaims>qualifyingCount)invalid('CHALLENGE_LEDGER_INVALID');
 const progress=projectMonthlyChallenge(program,{tenantId,programId,version,referrerId:clientId,monthKey,qualifyingCount,alreadyAwarded},
 {tenantId,referrerId:clientId,asOfUtc:input.asOfUtc});
 const event:LifecycleEvent={revision,programVersion:version,state:state as LifecycleEvent['state']};
 return {...progress,name:draft.name,phase:administrativePhase(event,draft.rules,Date.parse(input.asOfUtc)),reversedClaims};
}
