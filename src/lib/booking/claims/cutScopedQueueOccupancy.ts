import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {resolveCutScopedClaimModeInTx} from './cutScopedClaimsPolicy';
import {bindBookingSlotClaimTx} from './BookingSlotClaimSqlStore';
import {absoluteSlotStartsForInterval} from './slotClaimMath';
import {assertEmployeeIntervalAvailable} from '@/lib/scheduleIntegrity';
export type ScopedQueueInput={tenantId:string|null|undefined;branchId:number;empId:number;businessDate:string;startAt:Date;endAt:Date;durationMinutes:number|null;force?:boolean;linkedBookingId?:number|null};
const deny=()=>Error('SCOPED_QUEUE_UNPROVEN');
export async function assertScopedQueueCreateInTx(tx:Transaction,input:ScopedQueueInput,env:NodeJS.ProcessEnv=process.env):Promise<'legacy'|'cut_enforce'>{
  const mode=await resolveCutScopedClaimModeInTx(tx,input,env);
  if(mode==='legacy')return mode;
  const a=input.startAt.getTime(),b=input.endAt.getTime(),d=input.durationMinutes;
  if(input.force||input.linkedBookingId!=null||typeof d!=='number'||!Number.isSafeInteger(d)||d<1||d>1440||
    !Number.isFinite(a)||!Number.isFinite(b)||b-a!==d*60000)throw deny();
  const fields=await tx.request().query<{Ready:number}>(`
    SELECT CASE WHEN COL_LENGTH(N'dbo.QueueTickets',N'BranchID') IS NOT NULL AND
     COL_LENGTH(N'dbo.QueueTickets',N'EstimatedStartTime') IS NOT NULL AND
     EXISTS(SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id
     WHERE c.object_id=OBJECT_ID(N'dbo.QueueTickets',N'U') AND c.name=N'DurationMinutes' AND t.name=N'int' AND c.max_length=4)
    THEN 1 ELSE 0 END AS Ready`);
  if(fields.recordset.length!==1||fields.recordset[0].Ready!==1)throw deny();
  const slots=absoluteSlotStartsForInterval({startAt:input.startAt,endAt:input.endAt});
  if(!slots.length||slots.length>289)throw deny();
  const claims=await bindBookingSlotClaimTx(tx).listByEmpSlots({empId:input.empId,slotStartsUtcMs:slots});
  const now=Date.now();
  if(claims.some(c=>c.claimType!=='HOLD'||c.expiresAtUtcMs===null||c.expiresAtUtcMs>now))throw deny();
  // Canonical claim/queue writers hold the same employee lock across branch/date.
  // No manual priority override or default/guessed queue duration.
  await assertEmployeeIntervalAvailable({empId:input.empId,branchId:input.branchId,operationalDate:input.businessDate,
    startAt:input.startAt,endAt:input.endAt,transaction:tx,installedSchemaOnly:true});
  return mode;
}
export async function assertPersistedScopedQueueInTx(tx:Transaction,input:ScopedQueueInput,ticketId:number):Promise<void>{
  const r=await tx.request().input('id',sql.Int,ticketId).query<{QueueTicketID:number;BranchID:number;EmpID:number;QueueDate:string;Status:string;EstimatedStartTime:Date;DurationMinutes:number}>(`
    SELECT QueueTicketID,BranchID,EmpID,CONVERT(char(10),QueueDate,23) AS QueueDate,Status,EstimatedStartTime,DurationMinutes
    FROM dbo.QueueTickets WITH(UPDLOCK,HOLDLOCK) WHERE QueueTicketID=@id`);
  const x=r.recordset[0];
  if(r.recordset.length!==1||!x||x.QueueTicketID!==ticketId||x.BranchID!==input.branchId||x.EmpID!==input.empId||
    x.QueueDate!==input.businessDate||x.Status!=='waiting'||x.DurationMinutes!==input.durationMinutes||
    !x.EstimatedStartTime||new Date(x.EstimatedStartTime).getTime()!==input.startAt.getTime())throw deny();
}
