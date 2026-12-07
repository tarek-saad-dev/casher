import {NextRequest,NextResponse} from 'next/server';
import {getPool} from '@/lib/db';
import {secureBffKey,cutClubTenant,getCutClubSession} from '@/lib/cut-club/memberOtp';
import {stageRewardPoolReady,readRecentStageRewardPurchases} from '@/lib/cut-club/stagingRewardSqlPort';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex'};
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers});

/** Existing committed receipt history only. Never starts or retries a purchase.
 * The session supplies identity, never query parameters. No voucher code is returned.
 */
export async function GET(req:NextRequest){
  if(!secureBffKey(req.headers.get('authorization')))
    return reply({ok:false,code:'UNAUTHORIZED'},401);
  if(process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED!=='true')
    return reply({ok:false,code:'REWARD_PURCHASE_NOT_RELEASED'},403);
  if(req.nextUrl.search)return reply({ok:false,code:'INVALID_REQUEST'},400);
  const requestKey=req.headers.get('x-cut-club-request-key');
  if(requestKey!==null&&!/^[A-Za-z0-9_-]{20,64}$/.test(requestKey))
    return reply({ok:false,code:'INVALID_REQUEST'},400);
  const token=req.headers.get('x-cut-club-session');
  if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return reply({ok:false,code:'SESSION_REQUIRED'},401);
  try{
    const tenant=cutClubTenant();
    if(tenant!=='413d433e-f36b-1410-8820-009ec495c7e1'||process.env.CUT_CLUB_AUTH_TENANT_CODE!=='CASHER_BOOT')
      return reply({ok:false,code:'PURCHASE_SCOPE_NOT_APPROVED'},403);
    const pool=await getPool();
    if(!await stageRewardPoolReady(pool))return reply({ok:false,code:'REWARD_HISTORY_UNAVAILABLE'},503);
    const member=await getCutClubSession(token);
    if(!member||member.linkStatus!=='ACTIVE'||!member.legacyClientId||!member.accountId||member.tenantId.toLowerCase()!==tenant.toLowerCase())
      return reply({ok:false,code:'SESSION_REQUIRED'},401);
    const owner={tenantId:tenant,customerId:member.legacyClientId};
    // Public history must never expose legacy/unattributed receipts or another
    // member's history after a customer is relinked.
    const receipts=await readRecentStageRewardPurchases(pool,owner,token,requestKey??undefined,member.accountId);
    if(!receipts)return reply({ok:false,code:'SESSION_REQUIRED'},401);
    // Absence is deliberately UNCONFIRMED: a concurrent request may still commit.
    // Never initiate a purchase or return a voucher secret during recovery.
    if(requestKey!==null){
      if(receipts.length>1)return reply({ok:false,code:'REWARD_HISTORY_UNAVAILABLE'},503);
      return reply(receipts.length===1?{ok:true,status:'COMMITTED',receipt:receipts[0]}:{ok:true,status:'UNCONFIRMED'});
    }
    return reply({ok:true,receipts});
  }catch{return reply({ok:false,code:'REWARD_HISTORY_UNAVAILABLE'},503);}
}
