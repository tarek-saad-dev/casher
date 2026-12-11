import 'server-only';
import {getPool,sql} from '@/lib/db';
import {readOwnedReferralProgramAnalytics} from './programAnalyticsRead';
import {draftManagementEnabled} from './programDraftRepository';
import {DraftError} from './programDraftContract';
import {parseProgramId} from './programLifecycle';
export function programAnalyticsEnabled(){
 return draftManagementEnabled()&&process.env.REFERRAL_PROGRAM_ANALYTICS_ENABLED==='true';
}
export async function readAdminReferralProgramAnalytics(tenantId:string,programId:string,monthKey:string){
 if(!programAnalyticsEnabled())throw new DraftError('ANALYTICS_DISABLED',503);
 const id=parseProgramId(programId);
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)||monthKey.startsWith('0000'))throw new DraftError('ANALYTICS_INVALID_MONTH',400);
 const tx=new sql.Transaction(await getPool());
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const result=await readOwnedReferralProgramAnalytics(tx,{tenantId,programId:id,monthKey});
  await tx.commit();return result;
 }catch(e){await tx.rollback().catch(()=>null);throw e;}
}
