import 'server-only';
import {getPool,sql} from '@/lib/db';
import {getCutClubSession} from '@/lib/cut-club/memberOtp';
import {readOwnedUnifiedRewards} from './programUnifiedRewardsRead';

export function memberDynamicRewardsReadEnabled(){
 return process.env.CUT_CLUB_DYNAMIC_REWARDS_READ_ENABLED==='true';
}
/** Separate opt-in read contract; existing wallet and storefront unchanged. */
export async function readMemberDynamicRewards(token:unknown){
 if(!memberDynamicRewardsReadEnabled())throw Error('DYNAMIC_REWARDS_READ_DISABLED');
 const tx=new sql.Transaction(await getPool());
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  // The session, approved link and reward snapshot share one transaction.
  // A concurrent revoke/unlink or phone change cannot slip between reads.
  const session=await getCutClubSession(token,tx);
  if(!session){await tx.commit();return null;}
  if(session.linkStatus!=='ACTIVE'||!session.legacyClientId){
   await tx.commit();return {status:'LINK_REQUIRED' as const,rewards:null};
  }
  const rewards=await readOwnedUnifiedRewards(tx,{tenantId:session.tenantId,clientId:session.legacyClientId});
  await tx.commit();
  return {status:'ACTIVE' as const,rewards};
 }catch(e){await tx.rollback().catch(()=>null);throw e;}
}
