import {NextRequest,NextResponse} from 'next/server';
import {secureBffKey} from '@/lib/cut-club/memberOtp';
import {readMemberRescheduleMetadataReadiness} from '@/lib/booking/memberBookingReadiness';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
export async function GET(req:NextRequest){
  if(!secureBffKey(req.headers.get('authorization')))return NextResponse.json({ok:false,code:'UNAUTHORIZED'},{status:401,headers});
  if(new URL(req.url).search)return NextResponse.json({ok:false,code:'INVALID_REQUEST'},{status:400,headers});
  try{return NextResponse.json(await readMemberRescheduleMetadataReadiness(),{status:200,headers});}
  catch{return NextResponse.json({ok:false,code:'READINESS_UNAVAILABLE'},{status:503,headers});}
}
