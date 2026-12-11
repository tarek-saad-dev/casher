import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {referralRewardRedemptionEnabled,ReferralCheckoutError} from '@/lib/referrals/referralCheckoutPolicy';
import {listTenantReferralRewardWallet} from '@/lib/referrals/referralRewardWallet.service';
import {parseSqlClientId} from '@/lib/referrals/referralPreviewPolicy';
import {getPool,sql} from '@/lib/db';
import {readOwnedUnifiedRewards} from '@/lib/referrals/programUnifiedRewardsRead';
import {disposableDynamicCheckoutEnabled,disposableDynamicCreditEnabled,assertDisposableDynamicCheckoutTransaction} from '@/lib/referrals/programWriterRollbackGuard';
import {dynamicPosPreviewEnabled} from '@/lib/referrals/dynamicPosPreviewService';
import {DraftError} from '@/lib/referrals/programDraftContract';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});
export async function GET(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 const mode=req.nextUrl.searchParams.get('mode');
 const readOnly=mode==='unified-read';
 if(readOnly?!dynamicPosPreviewEnabled():!referralRewardRedemptionEnabled())return reply({ok:false,code:'REFERRALS_NOT_READY'},503);
 const clientId=parseSqlClientId(req.nextUrl.searchParams.get('clientId'));
 if(clientId===null)return reply({ok:false,code:'INVALID_CLIENT'},400);
 if(mode==='unified'||readOnly){
  if(!readOnly&&!disposableDynamicCheckoutEnabled())return reply({ok:false,code:'REFERRALS_NOT_READY'},503);
  try{
   const tx=new sql.Transaction(await getPool());await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   try{
    if(!readOnly)await assertDisposableDynamicCheckoutTransaction(tx);
    const wallet=await readOwnedUnifiedRewards(tx,{tenantId:auth.tenantId,clientId});
    await tx.commit();
    return reply({ok:true,previewOnly:true,clientId,disposableCheckout:!readOnly,creditCheckoutAvailable:!readOnly&&disposableDynamicCreditEnabled(),
      ...wallet,vouchers:wallet.vouchers.map(v=>({...v,redemptionEnabled:!readOnly}))});
   }catch(e){await tx.rollback().catch(()=>null);throw e;}
  }catch(e){return reply({ok:false,code:e instanceof DraftError?e.code:'REFERRAL_WALLET_FAILED'},e instanceof DraftError?e.status:503);}
 }
 try{return reply({ok:true,previewOnly:true,clientId,vouchers:await listTenantReferralRewardWallet({tenantId:auth.tenantId,clientId})});}
 catch(e){if(e instanceof ReferralCheckoutError)return reply({ok:false,code:e.code,error:e.message},e.status);
 return reply({ok:false,code:'REFERRAL_WALLET_FAILED'},500);}
}
