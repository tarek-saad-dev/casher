import {NextRequest,NextResponse} from 'next/server';
import {getPool} from '@/lib/db';
import {readRewardRequestJson} from '@/lib/cut-club/rewardRequestJson';
import {secureBffKey,ClubAuthError,cutClubTenant,cutClubSessionMaySpend} from '@/lib/cut-club/memberOtp';
import {purchaseRewardWithVerifiedSession} from '@/lib/cut-club/stagingRewardSettlement';
import {
  stageRewardPoolReady,createStageSqlRewardPurchasePort,
  productionRewardPoolReady,createProductionSqlRewardPurchasePort,verifyProductionRewardOwnerBranch,
} from '@/lib/cut-club/stagingRewardSqlPort';
import {productionRewardPurchaseScope} from '@/lib/cut-club/rewardPurchaseProductionPolicy';
import {rewardPricingV2Enabled} from '@/lib/cut-club/rewardPricingV2';
import {mysteryBoxEnabled} from '@/lib/cut-club/mysteryBox';

import {approvedStageRewardScope,verifyStageRewardOwnerBranch} from '@/lib/cut-club/stagingRewardScope';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex'};
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers});
const validKey=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9_-]{20,64}$/.test(s);

/**
 * Integration pilot only. A prepared account-bound intent is mandatory. Production last132 categorically fails the DB/login guard both
 * BEFORE and INSIDE the SERIALIZABLE transaction, even if a flag is set.
 */
function configuredTenant():string|null{
  try{return cutClubTenant();}catch{return null;}
}
type PurchaseBody={itemId:number;idempotencyKey:string;expectedCoins:number;expectedGems?:number};
/** Rewards v2 (production only) also accepts the gems price the member agreed to; coins may then be 0. */
async function readPurchaseBody(req:NextRequest,anyItem=false,pricingV2=false):Promise<PurchaseBody|null>{
  if(req.nextUrl.search)return null;
  let data:unknown;
  try{data=await readRewardRequestJson(req);}catch{return null;}
  if(!data||typeof data!=='object'||Array.isArray(data))return null;
  const keys=Object.keys(data).sort().join(',');
  const withGems=pricingV2&&keys==='expectedCoins,expectedGems,idempotencyKey,itemId';
  if(keys!=='expectedCoins,idempotencyKey,itemId'&&!withGems)return null;
  const {itemId,idempotencyKey,expectedCoins,expectedGems}=data as {itemId:unknown;idempotencyKey:unknown;expectedCoins:unknown;expectedGems?:unknown};
  const gems=withGems?expectedGems:0;
  if(!Number.isSafeInteger(itemId)||(anyItem?((itemId as number)<1||(itemId as number)>2147483647):![15,16,17,18].includes(itemId as number))||!validKey(idempotencyKey)||
     typeof expectedCoins!=='number'||!Number.isFinite(expectedCoins)||expectedCoins<0||
     expectedCoins>Number.MAX_SAFE_INTEGER/100||Number(expectedCoins.toFixed(2))!==expectedCoins||
     typeof gems!=='number'||!Number.isSafeInteger(gems)||gems<0||gems>1000||
     (expectedCoins<=0&&gems<=0))
    return null;
  return withGems?{itemId:itemId as number,idempotencyKey,expectedCoins,expectedGems:gems}:{itemId:itemId as number,idempotencyKey,expectedCoins};
}

export async function POST(req:NextRequest){
  if(!secureBffKey(req.headers.get('authorization')))
    return reply({ok:false,code:'UNAUTHORIZED'},401);
  const production=productionRewardPurchaseScope(configuredTenant());
  if(production){
    // Production: the customer comes only from the verified session, the branch
    // from server config, stock must be counted, and the price must match.
    const v2=rewardPricingV2Enabled();
    // A mystery box is bought like a reward (coins only); the prize is drawn inside the same transaction.
    const box=v2&&mysteryBoxEnabled();
    const body=await readPurchaseBody(req,true,v2);
    if(!body)return reply({ok:false,code:'INVALID_REQUEST'},400);
    try{
      // A device can stay signed in for months: spending needs a WhatsApp code from the last 30 days.
      if(!(await cutClubSessionMaySpend(req.headers.get('x-cut-club-session'))))
        return reply({ok:false,code:'RECENT_OTP_REQUIRED'},403);
      const pool=await getPool();
      const result=await purchaseRewardWithVerifiedSession({
        enabled:true,requirePreparedIntent:false,
        trustedTenantId:production.tenant,trustedBranchId:production.branchId,
        cookieToken:req.headers.get('x-cut-club-session'),
        nowSeconds:Math.floor(Date.now()/1000),
        ...body,
        stageReady:()=>productionRewardPoolReady(pool,production.db,v2,box),
        verifyOwnedCustomerAndBranch:owner=>verifyProductionRewardOwnerBranch(pool,owner),
        port:createProductionSqlRewardPurchasePort(pool,production.db,v2,box),
      });
      if(!result.ok)return reply({ok:false,code:'REWARD_PURCHASE_UNAVAILABLE'},409);
      return reply(result);
    }catch(err){
      if(err instanceof ClubAuthError)return reply({ok:false,code:err.code},err.status);
      return reply({ok:false,code:'REWARD_PURCHASE_UNAVAILABLE'},503);
    }
  }
  if(process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED!=='true'||
     process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED!=='true')
    return reply({ok:false,code:'REWARD_PURCHASE_NOT_RELEASED'},403);
  const body=await readPurchaseBody(req);
  if(!body)return reply({ok:false,code:'INVALID_REQUEST'},400);
  const {itemId,idempotencyKey,expectedCoins}=body;

  try{
    const scope=approvedStageRewardScope();
    if(!scope)return reply({ok:false,code:'PURCHASE_SCOPE_NOT_APPROVED'},403);
    const {tenant,branchId}=scope;
    const pool=await getPool();
    const result=await purchaseRewardWithVerifiedSession({
      enabled:true,requirePreparedIntent:true,trustedTenantId:tenant,trustedBranchId:branchId,
      cookieToken:req.headers.get('x-cut-club-session'),
      nowSeconds:Math.floor(Date.now()/1000),
      itemId,idempotencyKey,expectedCoins,
      stageReady:()=>stageRewardPoolReady(pool),
      verifyOwnedCustomerAndBranch:owner=>verifyStageRewardOwnerBranch(pool,owner),
      port:createStageSqlRewardPurchasePort(pool),
    });
    if(!result.ok)return reply({ok:false,code:'REWARD_PURCHASE_UNAVAILABLE'},409);
    return reply(result);
  }catch(err){
    if(err instanceof ClubAuthError)return reply({ok:false,code:err.code},err.status);
    return reply({ok:false,code:'REWARD_PURCHASE_UNAVAILABLE'},503);
  }
}
export async function GET(){return reply({ok:false,code:'REWARD_PURCHASE_NOT_RELEASED'},403);}
export async function OPTIONS(){return reply({ok:false,code:'REWARD_PURCHASE_NOT_RELEASED'},403);}
