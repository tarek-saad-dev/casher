import {NextRequest,NextResponse} from 'next/server';
import {isAuthResult,requireAdmin} from '@/lib/api-auth';
import {getPool} from '@/lib/db';
import {DEFAULT_REFERRAL_TREE_SETTINGS,parseReferralTreeSettings,referralTreeAdminEnabled,referralTreeEnabled,TreeSettingsError} from '@/lib/referrals/tree/treeSettings';
import {readTenantTreeSettings,saveTenantTreeSettings,TreeRevisionConflict} from '@/lib/referrals/tree/treeEngine';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});

/** The referral tree numbers for this tenant. Defaults are suggestions until the owner saves them. */
export async function GET(){
 const auth=await requireAdmin();if(!isAuthResult(auth))return auth;
 if(!referralTreeAdminEnabled())return reply({ok:false,code:'TREE_NOT_READY'},503);
 try{
  const s=await readTenantTreeSettings(await getPool(),auth.tenantId);
  return reply({ok:true,stored:s.stored,storedInvalid:s.stored&&!s.settings,revision:s.revision,
   settings:s.settings??DEFAULT_REFERRAL_TREE_SETTINGS,defaults:DEFAULT_REFERRAL_TREE_SETTINGS,payoutsOn:referralTreeEnabled()});
 }catch{return reply({ok:false,code:'TREE_SETTINGS_UNAVAILABLE'},503);}
}

export async function PUT(req:NextRequest){
 const auth=await requireAdmin();if(!isAuthResult(auth))return auth;
 if(!referralTreeAdminEnabled())return reply({ok:false,code:'TREE_NOT_READY'},503);
 const body=await req.json().catch(()=>null) as {expectedRevision?:unknown;settings?:unknown}|null;
 const expected=body?.expectedRevision===null?null:Number(body?.expectedRevision);
 if(!body||(expected!==null&&(!Number.isSafeInteger(expected)||expected<1)))return reply({ok:false,code:'TREE_REVISION_REQUIRED'},400);
 try{
  const settings=parseReferralTreeSettings(body.settings);
  const saved=await saveTenantTreeSettings({tenantId:auth.tenantId,expectedRevision:expected,settings,userId:auth.userId});
  return reply({ok:true,revision:saved.revision,settings});
 }catch(e){
  if(e instanceof TreeSettingsError)return reply({ok:false,code:e.code,field:e.field??null},400);
  if(e instanceof TreeRevisionConflict)return reply({ok:false,code:e.message},409);
  return reply({ok:false,code:'TREE_SETTINGS_UNAVAILABLE'},503);
 }
}
