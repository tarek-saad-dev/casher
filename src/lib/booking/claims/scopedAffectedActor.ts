import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {cutScopedClaimsModeConfigured,resolveCutScopedClaimModeInTx} from './cutScopedClaimsPolicy';
export type ScopedAffectedStaffActor={tenantId:string;branchId:number;userId:number};
const deny=()=>Error('SCOPED_AFFECTED_ACTOR_UNPROVEN');
export async function assertScopedAffectedActorInTx(tx:Transaction,input:{bookingId:number;actor:ScopedAffectedStaffActor;userId:number},env:NodeJS.ProcessEnv=process.env){
 if(!cutScopedClaimsModeConfigured(env))return {handled:false as const};
 const {actor}=input;if(!Number.isSafeInteger(input.bookingId)||input.bookingId<1||!Number.isSafeInteger(actor.userId)||actor.userId<1||actor.userId!==input.userId)throw deny();
 const result=await tx.request().input('id',sql.Int,input.bookingId).query<{BranchID:number;AssignedEmpID:number;TenantId:string;ClientID:number}>(`
 SELECT b.BranchID,b.AssignedEmpID,c.TenantId,b.ClientID FROM dbo.Bookings b WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=b.ClientID WHERE b.BookingID=@id`);
 const row=result.recordset[0];if(result.recordset.length!==1||!row)throw deny();
 if(await resolveCutScopedClaimModeInTx(tx,{tenantId:actor.tenantId,branchId:row.BranchID,empId:row.AssignedEmpID},env)!=='cut_enforce')return {handled:false as const};
 if(row.BranchID!==actor.branchId||String(row.TenantId).toLowerCase()!==actor.tenantId.toLowerCase())throw deny();
 return {handled:true as const,branchId:row.BranchID,empId:row.AssignedEmpID,clientId:row.ClientID};
}
