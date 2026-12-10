import {NextRequest,NextResponse} from 'next/server';
import {getPool} from '@/lib/db';
import {secureBffKey,getCutClubSession} from '@/lib/cut-club/memberOtp';
import {stageRewardPoolReady,manageStageRewardIntent,type StageRewardIntentOperation} from '@/lib/cut-club/stagingRewardSqlPort';
import {approvedStageRewardScope,verifyStageRewardOwnerBranch} from '@/lib/cut-club/stagingRewardScope';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex'};
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers});
const key=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{20,64}$/.test(v);
async function boundedOperation(req:NextRequest):Promise<StageRewardIntentOperation|null>{
  if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')||!req.body)return null;
  const length=Number(req.headers.get('content-length')||'0');
  if(!Number.isFinite(length)||length<0||length>1024)return null;
  const reader=req.body.getReader();let size=0;let raw='';
  const decoder=new TextDecoder('utf-8',{fatal:true});
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>1024){await reader.cancel();return null;}
      raw+=decoder.decode(value,{stream:true});
    }
    raw+=decoder.decode();
    const data=JSON.parse(raw);
    if(!data||typeof data!=='object'||Array.isArray(data))return null;
    const fields=Object.keys(data).sort().join(',');
    if(data.action==='prepare'&&fields==='action,expectedCoins,itemId'&&
       [15,16,17,18].includes(data.itemId)&&typeof data.expectedCoins==='number'&&
       Number.isFinite(data.expectedCoins)&&data.expectedCoins>0&&data.expectedCoins<=Number.MAX_SAFE_INTEGER/100&&
       Number(data.expectedCoins.toFixed(2))===data.expectedCoins)
      return {kind:'prepare',consent:{itemId:data.itemId,expectedCoins:data.expectedCoins}};
    if((data.action==='cancel'||data.action==='acknowledge')&&fields==='action,requestKey'&&key(data.requestKey))
      return {kind:data.action,requestKey:data.requestKey};
    return null;
  }catch{return null;}finally{reader.releaseLock();}
}
async function request(req:NextRequest,mutating:boolean){
  if(!secureBffKey(req.headers.get('authorization')))return reply({ok:false,code:'UNAUTHORIZED'},401);
  if(process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED!=='true'||
     process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED!=='true')return reply({ok:false,code:'REWARD_PURCHASE_NOT_RELEASED'},403);
  if(req.nextUrl.search)return reply({ok:false,code:'INVALID_REQUEST'},400);
  const token=req.headers.get('x-cut-club-session');
  if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return reply({ok:false,code:'SESSION_REQUIRED'},401);
  const operation:StageRewardIntentOperation|null=mutating?await boundedOperation(req):{kind:'read'};
  if(!operation)return reply({ok:false,code:'INVALID_REQUEST'},400);
  try{
    const scope=approvedStageRewardScope();
    if(!scope)return reply({ok:false,code:'PURCHASE_SCOPE_NOT_APPROVED'},403);
    const pool=await getPool();
    if(!await stageRewardPoolReady(pool))return reply({ok:false,code:'REWARD_INTENT_UNAVAILABLE'},503);
    const session=await getCutClubSession(token);
    if(!session||session.linkStatus!=='ACTIVE'||!session.legacyClientId||
       session.tenantId.toLowerCase()!==scope.tenant)return reply({ok:false,code:'SESSION_REQUIRED'},401);
    const owner={tenantId:scope.tenant,branchId:scope.branchId,customerId:session.legacyClientId,accountId:session.accountId};
    if(!await verifyStageRewardOwnerBranch(pool,owner))return reply({ok:false,code:'PURCHASE_SCOPE_NOT_APPROVED'},403);
    const intent=await manageStageRewardIntent(pool,owner,token,operation);
    if(!intent)return reply({ok:false,code:'REWARD_INTENT_UNAVAILABLE'},409);
    return reply({ok:true,intent});
  }catch{return reply({ok:false,code:'REWARD_INTENT_UNAVAILABLE'},503);}
}
export async function GET(req:NextRequest){return request(req,false);}
export async function POST(req:NextRequest){return request(req,true);}
