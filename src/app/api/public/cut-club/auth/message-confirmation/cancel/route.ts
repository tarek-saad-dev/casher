import {NextRequest,NextResponse} from 'next/server';
import {secureBffKey,cancelCutClubMessageConfirmation} from '@/lib/cut-club/memberOtp';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
export async function POST(req:NextRequest){
  if(!secureBffKey(req.headers.get('authorization')))return NextResponse.json({ok:false,code:'UNAUTHORIZED'},{status:401,headers});
  try{const data=await req.json();if(typeof data?.pendingToken!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(data.pendingToken))return NextResponse.json({ok:false,code:'INVALID_REQUEST'},{status:400,headers});
    await cancelCutClubMessageConfirmation(data.pendingToken);return NextResponse.json({ok:true},{headers});
  }catch{return NextResponse.json({ok:false,code:'MESSAGE_CONFIRMATION_UNAVAILABLE'},{status:503,headers});}
}
