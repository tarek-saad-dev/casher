import {NextResponse} from 'next/server';
import {isAuthResult,requireAdmin} from '@/lib/api-auth';
import {referralTreeEnabled} from '@/lib/referrals/tree/treeSettings';
import {reconcileReferralTree} from '@/lib/referrals/tree/treeEngine';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});

/** Re-runs the last 120 days of referred customers' invoices (idempotent) and takes back rewards whose
 * invoice was refunded. Only while payouts are on. */
export async function POST(){
 const auth=await requireAdmin();if(!isAuthResult(auth))return auth;
 if(!referralTreeEnabled())return reply({ok:false,code:'TREE_PAYOUTS_OFF'},503);
 try{return reply({ok:true,result:await reconcileReferralTree({tenantId:auth.tenantId})});}
 catch{return reply({ok:false,code:'TREE_RECONCILE_FAILED'},503);}
}
