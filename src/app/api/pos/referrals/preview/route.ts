import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {referralCheckoutEnabled} from '@/lib/referrals/referralCheckoutPolicy';
import {getTenantReferralPreview,ReferralPreviewNotFoundError,ReferralPreviewUnavailableError} from '@/lib/referrals/referralPreview.service';
import {normalizeReferralCustomerCode,parseSqlClientId} from '@/lib/referrals/referralPreviewPolicy';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});
export async function GET(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 if(!referralCheckoutEnabled())return reply({ok:false,code:'REFERRALS_NOT_READY'},503);
 const code=normalizeReferralCustomerCode(req.nextUrl.searchParams.get('code'));
 const referredClientId=parseSqlClientId(req.nextUrl.searchParams.get('referredClientId'));
 if(!code||referredClientId===null)return reply({ok:false,code:'INVALID_REFERRAL_PREVIEW'},400);
 try{return reply(await getTenantReferralPreview({tenantId:auth.tenantId,code,referredClientId}));}
 catch(e){if(e instanceof ReferralPreviewNotFoundError)return reply({ok:false,code:'NOT_FOUND'},404);
 if(e instanceof ReferralPreviewUnavailableError)return reply({ok:false,code:'REFERRALS_NOT_READY'},503);
 return reply({ok:false,code:'REFERRAL_PREVIEW_FAILED'},500);}
}
