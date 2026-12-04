import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {referralRewardRedemptionEnabled,ReferralCheckoutError} from '@/lib/referrals/referralCheckoutPolicy';
import {listTenantReferralRewardWallet} from '@/lib/referrals/referralRewardWallet.service';
import {parseSqlClientId} from '@/lib/referrals/referralPreviewPolicy';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});
export async function GET(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 if(!referralRewardRedemptionEnabled())return reply({ok:false,code:'REFERRALS_NOT_READY'},503);
 const clientId=parseSqlClientId(req.nextUrl.searchParams.get('clientId'));
 if(clientId===null)return reply({ok:false,code:'INVALID_CLIENT'},400);
 try{return reply({ok:true,previewOnly:true,clientId,vouchers:await listTenantReferralRewardWallet({tenantId:auth.tenantId,clientId})});}
 catch(e){if(e instanceof ReferralCheckoutError)return reply({ok:false,code:e.code,error:e.message},e.status);
 return reply({ok:false,code:'REFERRAL_WALLET_FAILED'},500);}
}
