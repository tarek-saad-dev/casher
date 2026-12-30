import 'server-only';
import {getPool,sql} from '@/lib/db';
import {resolveBookingSlotClaimsMode} from '@/lib/booking/claims/BookingSlotClaimFlags';
import {cutScopedClaimsRequested} from '@/lib/booking/claims/cutScopedClaimsPolicy';
import type {MemberCancellationBinding} from '@/lib/booking/memberBookingCancellationGuard';

const MAX_CHECKS=3;
const SOFT_TOTAL_BUDGET_MS=1500;
export function memberRescheduleCapabilityEnabled(env:NodeJS.ProcessEnv=process.env,tenantId?:string):boolean{
  return env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED==='true' && (resolveBookingSlotClaimsMode(env)==='enforce'||cutScopedClaimsRequested(tenantId,env));
}

/** Read-only source proof, not a promise of target slot availability or mutation authority.
 * The reviewed helper enforces a 250ms SQL lock wait and restores the connection setting.
 * Stop starting new checks after the total budget; always await and roll back the active
 * dedicated transaction. Do not race a SQL promise and abandon a held transaction.
 */
export async function readMemberRescheduleCapabilities(binding:MemberCancellationBinding,selectors:readonly {bookingId:number;code:string}[],env:NodeJS.ProcessEnv=process.env):Promise<Set<number>>{
  const available=new Set<number>();
  if(!memberRescheduleCapabilityEnabled(env,binding.tenantId)||!selectors.length||selectors.length>25)return available;
  const candidates=selectors.filter(s=>Number.isSafeInteger(s.bookingId)&&s.bookingId>0&&/^BK-[A-HJ-NP-Z2-9]{4,12}$/i.test(s.code)&&
    selectors.filter(other=>other.bookingId===s.bookingId).length===1 &&
    selectors.filter(other=>other.code.toUpperCase()===s.code.toUpperCase()).length===1).slice(0,MAX_CHECKS);
  if(!candidates.length)return available;
  const deadline=Date.now()+SOFT_TOTAL_BUDGET_MS;
  try{
    const db=await getPool();
    const {readRegularMemberRescheduleCapabilityInTx}=await import('@/lib/bookingRescheduleCore');
    for(const s of candidates){
      if(Date.now()>=deadline)break;
      const tx=new sql.Transaction(db);
      let begun=false,eligible=false,rolledBack=false;
      try{
        await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);begun=true;
        eligible=await readRegularMemberRescheduleCapabilityInTx(tx,binding,s.code,s.bookingId);
      }catch{/* no positive on query/connection failure */}
      finally{
        if(begun){try{await tx.rollback();rolledBack=true;}catch{/* fail closed; do not continue on uncertain cleanup */}}
      }
      if(!rolledBack)return new Set<number>();
      if(Date.now()>=deadline)break;
      if(eligible)available.add(s.bookingId);
    }
    return available;
  }catch{return new Set<number>();}
}
