/**
 * GET /api/public/cut-club/me — who the signed-in device belongs to, for the
 * booking contact step: the verified phone, the linked customer's name when the
 * account is linked, and whether the last WhatsApp code is recent enough to spend.
 * Identity comes only from the BFF key plus the opaque session; nothing from the
 * caller chooses whose record comes back.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import {
  ClubAuthError, CLUB_SPEND_OTP_MAX_AGE_SECONDS, cutClubOtpDisabled, getCutClubSession, readCutClubSessionDevice, secureBffKey,
} from '@/lib/cut-club/memberOtp';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
const reply=(value:unknown,status=200)=>NextResponse.json(value,{status,headers});

export async function GET(req:NextRequest){
  if(!secureBffKey(req.headers.get('authorization')))return reply({ok:false,code:'UNAUTHORIZED'},401);
  const token=req.headers.get('x-cut-club-session');
  try{
    const session=await getCutClubSession(token);
    const device=session?await readCutClubSessionDevice(token):null;
    if(!session||!device||session.linkStatus==='SUSPENDED')return reply({ok:false,code:'SESSION_REQUIRED'},401);
    let name:string|null=null;
    if(session.linkStatus==='ACTIVE'&&session.legacyClientId){
      const r=await (await getPool()).request()
        .input('tenant',sql.UniqueIdentifier,session.tenantId)
        .input('client',sql.Int,session.legacyClientId)
        .query<{Name:string|null}>(`SELECT TOP (1) LTRIM(RTRIM(Name)) AS Name FROM dbo.TblClient
          WHERE TenantId=@tenant AND ClientID=@client`);
      const n=r.recordset[0]?.Name;
      name=n&&n.length>=2?n.slice(0,80):null;
    }
    return reply({
      ok:true,
      phone:'0'+device.phoneNormalized.slice(2),
      name,
      linkStatus:session.linkStatus,
      maySpend:cutClubOtpDisabled()||device.otpAgeSeconds<=CLUB_SPEND_OTP_MAX_AGE_SECONDS,
    });
  }catch(err){
    if(err instanceof ClubAuthError)return reply({ok:false,code:err.code},err.status);
    return reply({ok:false,code:'CUT_CLUB_UNAVAILABLE'},503);
  }
}
