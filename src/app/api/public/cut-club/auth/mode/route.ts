import { NextRequest, NextResponse } from 'next/server';
import { cutClubOtpDisabled, secureBffKey } from '@/lib/cut-club/memberOtp';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={ 'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff' };

/** Whether sign-in asks for a WhatsApp code right now, so the website can word its buttons. */
export async function GET(req:NextRequest) {
  if(!secureBffKey(req.headers.get('authorization')))
    return NextResponse.json({ok:false,code:'UNAUTHORIZED'},{status:401,headers});
  return NextResponse.json({ok:true,otpRequired:!cutClubOtpDisabled()},{headers});
}
