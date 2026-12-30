import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAuthResult } from '@/lib/api-auth';
import { getPool, sql } from '@/lib/db';
import { cutClubTenant, normalizeCutClubPhone } from '@/lib/cut-club/memberOtp';
import { autoLinkWaitingMembers, readWaitingMemberMatches } from '@/lib/cut-club/memberAutoLink';
import { CLIENT_PHONE_SQL, EARNED_IN_WINDOW_SQL, POINTS_EXPIRY_DAYS, splitPointsByAge, visitedInWindowSql } from '@/lib/cut-club/memberReviewPoints';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const h={ 'Cache-Control':'private, no-store','X-Robots-Tag':'noindex' };
const reply=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:h});

/**
 * Admin review queue. `?summary=1` returns only the counts (CUT CLUB hub badge).
 * For accounts still waiting on review, each row also carries a read-only preview of
 * the old records that share its phone (name, visits, points and the expiry-window split), so
 * staff can see who is waiting and what comes with them before opening the account.
 */
export async function GET(req:NextRequest){
  const staff=await requireAdmin();
  if(!isAuthResult(staff)) return staff;
  try {
    const tenant=cutClubTenant();
    if(staff.tenantId.toLowerCase()!==tenant) return reply({ok:false,code:'NOT_FOUND'},404);
    const rawPhone=req.nextUrl.searchParams.get('phone');
    const phone=rawPhone?normalizeCutClubPhone(rawPhone):null;
    if(rawPhone&&!phone)return reply({ok:false,code:'INVALID_PHONE'},400);
    const db=await getPool();
    // No review step (Tarek 2026-12-26): link every waiting member whose number now has exactly one
    // profile, then count a member with no cashier profile yet as an accepted new member. Only a number
    // that still matches several profiles, or an account staff deliberately unlinked, is left waiting.
    await autoLinkWaitingMembers(db,tenant).catch(()=>null);
    const noProfile=new Set((await readWaitingMemberMatches(db,tenant))
      .filter(r=>r.Matches===0).map(r=>String(r.AccountID).toLowerCase()));
    type Acc={AccountID:string;LinkStatus:string;AccessStatus:string};
    const everyone=await db.request().input('tenant',sql.UniqueIdentifier,tenant)
      .query<Acc>(`SELECT AccountID,LinkStatus,AccessStatus FROM dbo.CutClubMemberAccount WHERE TenantId=@tenant`);
    const all:Acc[]=everyone.recordset;
    const isNew=(x:Acc)=>
      x.AccessStatus==='ENABLED'&&x.LinkStatus!=='ACTIVE'&&noProfile.has(String(x.AccountID).toLowerCase());
    const isWaiting=(x:Acc)=>
      x.AccessStatus==='ENABLED'&&x.LinkStatus!=='ACTIVE'&&!isNew(x);
    const total={
      Total:all.length,
      Active:all.filter((x:Acc)=>x.AccessStatus==='ENABLED'&&(x.LinkStatus==='ACTIVE'||isNew(x))).length,
      Pending:all.filter(isWaiting).length,
      Suspended:all.filter((x:Acc)=>x.AccessStatus==='SUSPENDED').length,
    };
    const accounts=await db.request().input('tenant',sql.UniqueIdentifier,tenant)
      .input('phone',sql.NVarChar(20),phone)
      .query<{AccountID:string;PhoneNormalized:string;LinkStatus:string;AccessStatus:string;CreatedAtUtc:Date;ClientName:string|null}>(`
        SELECT TOP(200) a.AccountID,a.PhoneNormalized,a.LinkStatus,a.AccessStatus,
          a.CreatedAtUtc,c.Name AS ClientName
        FROM dbo.CutClubMemberAccount a
        LEFT JOIN dbo.TblClient c ON c.TenantId=a.TenantId AND c.ClientID=a.LegacyClientID
        WHERE a.TenantId=@tenant AND (@phone IS NULL OR a.PhoneNormalized=@phone)
        ORDER BY a.CreatedAtUtc DESC
      `);
    const stats={
      all:total?.Total??0,active:total?.Active??0,review:total?.Pending??0,suspended:total?.Suspended??0,
    };
    if(req.nextUrl.searchParams.get('summary')==='1')return reply({ok:true,stats});
    const pendingRows=await db.request().input('tenant',sql.UniqueIdentifier,tenant)
      .input('phone',sql.NVarChar(20),phone)
      .query<{AccountID:string;Mobile:string|null;PhoneNormalized:string;Name:string|null;TotalVisits:number|null;
        PointsBalance:number|null;EarnedInWindow:number|null;VisitedInWindow:number|null;LastVisitDate:Date|null;HasLoyalty:number}>(`
        WITH listed AS (
          SELECT TOP(200) a.AccountID,a.PhoneNormalized,a.LinkStatus,a.AccessStatus
          FROM dbo.CutClubMemberAccount a
          WHERE a.TenantId=@tenant AND (@phone IS NULL OR a.PhoneNormalized=@phone)
          ORDER BY a.CreatedAtUtc DESC
        ), pending AS (
          SELECT AccountID,PhoneNormalized FROM listed
          WHERE AccessStatus='ENABLED' AND LinkStatus<>'ACTIVE'
        )
        SELECT p.AccountID,p.PhoneNormalized,c.Mobile,c.Name,cl.TotalVisits,cl.PointsBalance,cl.LastVisitDate,
          pts.EarnedInWindow,${visitedInWindowSql()} AS VisitedInWindow,CASE WHEN cl.ClientLoyaltyID IS NULL THEN 0 ELSE 1 END AS HasLoyalty
        FROM dbo.TblClient AS c
        ${CLIENT_PHONE_SQL}
        INNER JOIN pending p ON p.PhoneNormalized=normalized.Phone
        LEFT JOIN dbo.TblClientLoyalty cl ON cl.ClientID=c.ClientID AND cl.IsActive=1
        ${EARNED_IN_WINDOW_SQL}
        WHERE c.TenantId=@tenant
      `);
    type Preview={records:number;name:string|null;visits:number;points:number;valid:number;expiring:number;lastVisit:Date|null};
    const previews=new Map<string,Preview>();
    for(const r of pendingRows.recordset){
      if(normalizeCutClubPhone(r.Mobile)!==r.PhoneNormalized)continue;
      const key=String(r.AccountID).toLowerCase();
      const p=previews.get(key)||{records:0,name:null,visits:0,points:0,valid:0,expiring:0,lastVisit:null};
      const split=r.HasLoyalty===1?splitPointsByAge(r.PointsBalance,r.EarnedInWindow,r.VisitedInWindow):{balance:0,valid:0,expiring:0};
      p.records+=1;
      p.name=p.name||r.Name?.trim()||null;
      p.visits+=r.TotalVisits??0;
      p.points+=split.balance;p.valid+=split.valid;p.expiring+=split.expiring;
      if(r.LastVisitDate&&(!p.lastVisit||new Date(r.LastVisitDate)>new Date(p.lastVisit)))p.lastVisit=r.LastVisitDate;
      previews.set(key,p);
    }
    return reply({ok:true,expiryDays:POINTS_EXPIRY_DAYS,stats:{
      all:total?.Total??0,active:total?.Active??0,review:total?.Pending??0,suspended:total?.Suspended??0,
    },items:accounts.recordset.map(x=>({
      accountId:x.AccountID,phoneMasked:x.PhoneNormalized.slice(0,4)+'****'+x.PhoneNormalized.slice(-3),
      linkStatus:x.LinkStatus,accessStatus:x.AccessStatus,
      waiting:isWaiting({AccountID:x.AccountID,LinkStatus:x.LinkStatus,AccessStatus:x.AccessStatus}),
      newMember:isNew({AccountID:x.AccountID,LinkStatus:x.LinkStatus,AccessStatus:x.AccessStatus}),
      clientName:x.ClientName?.trim()||null,createdAt:x.CreatedAtUtc,
      legacyPreview:previews.get(String(x.AccountID).toLowerCase())??null,
    }))});
  }catch{return reply({ok:false,code:'CUT_CLUB_UNAVAILABLE'},503);}
}
/**
 * A staff operator must independently establish person-to-legacy-client ownership
 * in person. OTP alone never links an old balance automatically.
 */
export async function POST(req:NextRequest){
  const trustedOrigin=process.env.CUT_CLUB_CASHER_PUBLIC_ORIGIN ||
    (process.env.NODE_ENV==='production'?'https://ops.cutsaloon.com':req.nextUrl.origin);
  if(req.headers.get('origin')!==trustedOrigin ||
      !req.headers.get('content-type')?.startsWith('application/json'))
    return reply({ok:false,code:'ORIGIN_REQUIRED'},403);
  const staff=await requireAdmin();
  if(!isAuthResult(staff))return staff;
  try {
    const tenant=cutClubTenant();
    if(staff.tenantId.toLowerCase()!==tenant)return reply({ok:false,code:'NOT_FOUND'},404);
    const b=await req.json();
    if(!b||typeof b.accountId!=='string'||!/^\w{8}-[\w-]{27,36}$/.test(b.accountId)||
      !Number.isSafeInteger(b.clientId)||b.clientId<=0||
      b.proofType!=='IN_PERSON_ID' || b.confirmedInPerson!==true)
      return reply({ok:false,code:'INVALID_REVIEW_EVIDENCE'},400);
    const db=await getPool();
    const tx=new sql.Transaction(db);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      const account=await new sql.Request(tx)
        .input('tenant',sql.UniqueIdentifier,tenant).input('accountId',sql.UniqueIdentifier,b.accountId)
        .query<{PhoneNormalized:string;LinkStatus:string;AccessStatus:string;LegacyClientID:number|null}>(`
          SELECT PhoneNormalized,LinkStatus,AccessStatus,LegacyClientID
          FROM dbo.CutClubMemberAccount WITH (UPDLOCK,HOLDLOCK)
          WHERE TenantId=@tenant AND AccountID=@accountId
        `);
      const a=account.recordset[0];
      if(!a || a.LinkStatus==='ACTIVE' || a.AccessStatus==='SUSPENDED'){await tx.rollback();return reply({ok:false,code:'REVIEW_NOT_PENDING'},409);}
      const customer=await new sql.Request(tx)
        .input('tenant',sql.UniqueIdentifier,tenant).input('clientId',sql.Int,b.clientId)
        .query<{Mobile:string|null}>(`
          SELECT Mobile FROM dbo.TblClient WITH(HOLDLOCK)
          WHERE TenantId=@tenant AND ClientID=@clientId
        `);
      if(customer.recordset.length!==1 ||
        normalizeCutClubPhone(customer.recordset[0].Mobile)!==a.PhoneNormalized) {
        await tx.rollback();
        return reply({ok:false,code:'IDENTITY_MISMATCH'},409);
      }
      // One legacy client record can back at most one ACTIVE member wallet.
      const taken=await new sql.Request(tx)
        .input('tenant',sql.UniqueIdentifier,tenant).input('clientId',sql.Int,b.clientId)
        .input('accountId',sql.UniqueIdentifier,b.accountId)
        .query<{AccountID:string}>(`
          SELECT TOP (1) AccountID FROM dbo.CutClubMemberAccount WITH (UPDLOCK,HOLDLOCK)
          WHERE TenantId=@tenant AND LegacyClientID=@clientId AND LinkStatus='ACTIVE'
            AND AccountID<>@accountId
        `);
      if(taken.recordset.length>0){await tx.rollback();return reply({ok:false,code:'CLIENT_ALREADY_LINKED'},409);}
      const linked=await new sql.Request(tx)
        .input('tenant',sql.UniqueIdentifier,tenant).input('accountId',sql.UniqueIdentifier,b.accountId)
        .input('clientId',sql.Int,b.clientId).input('staffId',sql.Int,staff.userId)
        .query(`
          UPDATE dbo.CutClubMemberAccount
          SET LegacyClientID=@clientId,LinkStatus='ACTIVE',
              LinkApprovedAtUtc=SYSUTCDATETIME(),
              LinkApprovedBy=@staffId,LinkProofType='IN_PERSON_ID',UpdatedAtUtc=SYSUTCDATETIME()
          WHERE TenantId=@tenant AND AccountID=@accountId
            AND LinkStatus IN ('UNLINKED','REVIEW_REQUIRED') AND AccessStatus='ENABLED'
        `);
      if(linked.rowsAffected[0]!==1){await tx.rollback();return reply({ok:false,code:'REVIEW_CONFLICT'},409);}
      await tx.commit();
      return reply({ok:true,linkStatus:'ACTIVE'});
    }catch(error){await tx.rollback().catch(()=>null);throw error;}
  }catch{return reply({ok:false,code:'CUT_CLUB_UNAVAILABLE'},503);}
}
