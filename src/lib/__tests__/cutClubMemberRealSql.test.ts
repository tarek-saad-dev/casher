import { beforeAll,afterAll,beforeEach,describe,it,expect,vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {readFile} from 'node:fs/promises';
import mssql from 'mssql';

// This suite NEVER runs during ordinary tests, only on disposable localhost
// GitHub Actions MSSQL. All business data are synthetic fixtures.
const enabled=process.env.CUT_CLUB_EPHEMERAL_SQL==='1' &&
  process.env.CUT_CLUB_EPHEMERAL_HOST==='127.0.0.1' &&
  process.env.CI==='true';
const provider=vi.hoisted(()=>({send:vi.fn(),verify:vi.fn(),startMessage:vi.fn(),consumeMessage:vi.fn()}));
vi.mock('@/lib/integrations/drvowaClient',()=>({
  sendDrvowaCutClubOtp:provider.send,verifyDrvowaCutClubOtp:provider.verify,startDrvowaCutClubMessage:provider.startMessage,consumeDrvowaCutClubMessage:provider.consumeMessage,
}));
let pool:mssql.ConnectionPool|null=null;
vi.mock('@/lib/booking/publicBookingReader',()=>({
  listPublicUpcomingBookings:async()=>({bookings:[],meta:{count:0,hasMore:false}}),
}));
vi.mock('@/lib/db',async()=>({
  sql:(await import('mssql')).default,
  getPool:async()=>{
    if(!pool)throw Error('CUT_CLUB_TEST_SQL_POOL_NOT_READY');
    return pool;
  },
}));
import { startCutClubOtp,verifyCutClubOtp,getCutClubSession,logoutCutClubSession,digestToken,startCutClubMessageConfirmation,pollCutClubMessageConfirmation,cancelCutClubMessageConfirmation,cutClubSessionMaySpend } from '../cut-club/memberOtp';
import { loadCutClubWallet } from '../cut-club/memberWalletRead';
import { verifyCutClubMemberWalletSchema } from '../../../scripts/drvo/migrations/026-cut-club-member-wallet';

const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const phone='201557994946';
const inactiveClient='01100000000';

describe.skipIf(!enabled)('CUT CLUB REAL disposable SQL acceptance (NO staging / NO production)',()=>{
  beforeAll(async()=>{
    const pass=process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
    if(!pass)throw Error('MISSING_ISOLATED_PASSWORD');
    pool=await new mssql.ConnectionPool({
      server:'127.0.0.1',port:1433,database:'last132_agent',
      user:'drvo_agent',password:pass,
      options:{encrypt:false,trustServerCertificate:true},
      pool:{max:12,min:0,idleTimeoutMillis:5000},
    }).connect();
    process.env.CUT_CLUB_MEMBER_WALLET_ENABLED='true';
    process.env.CUT_CLUB_AUTH_TENANT_ID=tenant;
    process.env.CUT_CLUB_AUTH_TENANT_CODE='CUT_SALON_TEST';
  });
  afterAll(async()=>{await pool?.close();pool=null;});
  beforeEach(async()=>{
    await pool!.request().query(`
      DELETE FROM dbo.CutClubCustomerSession;
      DELETE FROM dbo.CutClubOtpPending;
      DELETE FROM dbo.CutClubMemberAccessAudit;
      DELETE FROM dbo.CutClubMemberAccount;
    `);
    process.env.CUT_CLUB_AUTO_LINK_UNIQUE_PHONE_ENABLED='false';
    provider.send.mockReset();provider.verify.mockReset();
    provider.send.mockImplementation(async()=>({
      challengeId:randomUUID(),status:'SENT',
      expiresAtUtc:new Date(Date.now()+240000).toISOString(),
      resendAfterSec:60,idempotentReplay:false,
    }));
    provider.verify.mockImplementation(async (params:{phone:string;purpose:string})=>({
      verified:true,phoneNormalized:params.phone,purpose:params.purpose,
    }));
  });
  it('production manifest verifies real tables, trusted constraints and unique indexes',async()=>{
    const result=await verifyCutClubMemberWalletSchema(pool!);
    expect(result).toEqual({ok:true,failures:[]});
  });
  it('signup creates an anonymous-linked customer account after verified WhatsApp phone',async()=>{
    const issued=await startCutClubOtp(inactiveClient,'CUT_CLUB_SIGNUP');
    expect(issued.pendingToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
    expect(auth.status).toBe('UNLINKED');
    expect((await loadCutClubWallet(auth.sessionToken))?.coins).toBeNull();
    const state=await pool!.request().input('digest',mssql.Char(64),digestToken(issued.pendingToken))
      .query<{Status:string}>(`SELECT Status FROM dbo.CutClubOtpPending WHERE TokenDigest=@digest`);
    expect(state.recordset[0]?.Status).toBe('CONSUMED');
    await expect(verifyCutClubOtp(issued.pendingToken,'123456')).rejects.toThrow('OTP_EXPIRED_OR_USED');
  });
  it('two historical customers sharing a phone are reviewed, not auto-claimed',async()=>{
    const issued=await startCutClubOtp('01557994946','LOGIN');
    const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
    expect(auth.status).toBe('REVIEW_REQUIRED');
    const pending=await loadCutClubWallet(auth.sessionToken);
    expect(pending?.ownedVouchers).toBeNull();
    expect(pending?.movements).toBeNull();
    const rows=await pool!.request().query<{LinkStatus:string;LegacyClientID:number|null}>(`
      SELECT LinkStatus,LegacyClientID FROM dbo.CutClubMemberAccount`);
    expect(rows.recordset).toHaveLength(1);
    expect(rows.recordset[0]).toMatchObject({LinkStatus:'REVIEW_REQUIRED',LegacyClientID:null});
  });
  it('after separately approved legacy binding reads ONLY this customer’s actual Coins, vouchers and ledger',async()=>{
    const issued=await startCutClubOtp('01557994946','LOGIN');
    const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
    await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant)
      .input('phone',mssql.NVarChar(20),phone)
      .query(`
        UPDATE dbo.CutClubMemberAccount
        SET LinkStatus='ACTIVE',LegacyClientID=7,LinkApprovedBy=1,
            LinkProofType='IN_PERSON_ID',LinkApprovedAtUtc=SYSUTCDATETIME()
        WHERE TenantId=@tenant AND PhoneNormalized=@phone
      `);
    const wallet=await loadCutClubWallet(auth.sessionToken);
    expect(wallet).toMatchObject({
      displayName:'عميل تجريبي',coins:225.75,tier:'ذهبي',completedVisits:8,
      ownedVouchers:[{id:'31',title:'ماسك وجه',status:'active'}],
      movements:[{id:'51',coinsDelta:25.25}],
    });
    expect(wallet?.ownedVouchers).toHaveLength(1);
    expect(wallet?.movements).toHaveLength(1);
    expect(wallet?.memberCode).not.toContain('ClientID');
    expect((wallet?.coins??0)).not.toBe(9000);
    expect(await loadCutClubWallet('X'.repeat(43))).toBeNull();
  });
  it('re-login after a historical phone change returns review-only without exposing or relinking a wallet',async()=>{
    const auth=await verifyCutClubOtp((await startCutClubOtp(phone,'LOGIN')).pendingToken,'123456');
    await pool!.request().query(`UPDATE dbo.CutClubMemberAccount
      SET LinkStatus='ACTIVE',LegacyClientID=7,LinkApprovedBy=1,
          LinkProofType='IN_PERSON_ID',LinkApprovedAtUtc=SYSUTCDATETIME()`);
    expect((await loadCutClubWallet(auth.sessionToken))?.coins).toBe(225.75);
    await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`UPDATE dbo.TblClient SET Mobile='01200000000' WHERE TenantId=@tenant AND ClientID=7`);
    try{
      const again=await verifyCutClubOtp((await startCutClubOtp(phone,'LOGIN')).pendingToken,'123456');
      expect(again.status).toBe('REVIEW_REQUIRED');
      expect(await getCutClubSession(again.sessionToken)).toMatchObject({linkStatus:'REVIEW_REQUIRED',legacyClientId:null});
      expect(await loadCutClubWallet(again.sessionToken)).toMatchObject({coins:null,movements:null,ownedVouchers:null});
      expect((await loadCutClubWallet(auth.sessionToken))?.coins).toBeNull();
      const binding=await pool!.request().query<{LegacyClientID:number}>(`SELECT LegacyClientID FROM dbo.CutClubMemberAccount`);
      expect(binding.recordset[0]?.LegacyClientID).toBe(7);
    }finally{
      await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`UPDATE dbo.TblClient SET Mobile='01557994946' WHERE TenantId=@tenant AND ClientID=7`);
    }
  });
  it('a unique phone match links automatically and writes explicit system proof, not forged staff approval',async()=>{
    process.env.CUT_CLUB_AUTO_LINK_UNIQUE_PHONE_ENABLED='true';
    await pool!.request().query(`
      INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name)
      VALUES(9,'413d433e-f36b-1410-8820-009ec495c7e1','01012345678',N'صاحب رقم فريد')
    `);
    try{
      const issued=await startCutClubOtp('01012345678','LOGIN');
      const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
      expect(auth.status).toBe('ACTIVE');
      const row=await pool!.request().query<{LegacyClientID:number;LinkProofType:string;LinkApprovedBy:number|null}>(`
        SELECT LegacyClientID,LinkProofType,LinkApprovedBy FROM dbo.CutClubMemberAccount
      `);
      expect(row.recordset[0]).toEqual({LegacyClientID:9,LinkProofType:'VERIFIED_PHONE_UNIQUE',LinkApprovedBy:null});
      const member=await getCutClubSession(auth.sessionToken);
      expect(member?.legacyClientId).toBe(9);
    }finally{
      await pool!.request().query(`DELETE FROM dbo.TblClient WHERE ClientID=9`);
      process.env.CUT_CLUB_AUTO_LINK_UNIQUE_PHONE_ENABLED='false';
    }
  });
  it('a member who signed up before the salon had a profile is linked once that one profile exists (no review step)',async()=>{
    const issued=await startCutClubOtp('01099887766','CUT_CLUB_SIGNUP');
    const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
    expect(auth.status).toBe('UNLINKED');
    await pool!.request().query(`
      INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name)
      VALUES(11,'413d433e-f36b-1410-8820-009ec495c7e1','01099887766',N'زيارة أولى')
    `);
    try{
      const member=await getCutClubSession(auth.sessionToken);
      expect(member).toMatchObject({linkStatus:'ACTIVE',legacyClientId:11});
      const row=await pool!.request().query<{LegacyClientID:number;LinkStatus:string;LinkProofType:string;LinkApprovedBy:number|null}>(`
        SELECT LegacyClientID,LinkStatus,LinkProofType,LinkApprovedBy FROM dbo.CutClubMemberAccount
      `);
      expect(row.recordset[0]).toEqual({LegacyClientID:11,LinkStatus:'ACTIVE',LinkProofType:'VERIFIED_PHONE_UNIQUE',LinkApprovedBy:null});
    }finally{
      await pool!.request().query(`DELETE FROM dbo.TblClient WHERE ClientID=11`);
    }
  });
  it('a staff-unlinked account is never re-linked on session read',async()=>{
    const issued=await startCutClubOtp('01099887755','CUT_CLUB_SIGNUP');
    const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
    await pool!.request().query(`UPDATE dbo.CutClubMemberAccount SET LinkProofType='STAFF_UNLINKED'`);
    await pool!.request().query(`
      INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name)
      VALUES(12,'413d433e-f36b-1410-8820-009ec495c7e1','01099887755',N'رقم اتفك')
    `);
    try{
      expect(await getCutClubSession(auth.sessionToken)).toMatchObject({linkStatus:'UNLINKED',legacyClientId:null});
    }finally{
      await pool!.request().query(`DELETE FROM dbo.TblClient WHERE ClientID=12`);
    }
  });
  it('suspension immediately hides wallet on same session; reason is audit-only and legacy ledger untouched',async()=>{
    const issued=await startCutClubOtp('01557994946','LOGIN');
    const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
    await pool!.request().query(`
      UPDATE dbo.CutClubMemberAccount
      SET LinkStatus='ACTIVE',LegacyClientID=7,LinkApprovedBy=1,
          LinkProofType='IN_PERSON_ID',LinkApprovedAtUtc=SYSUTCDATETIME()
    `);
    expect((await loadCutClubWallet(auth.sessionToken))?.coins).toBe(225.75);
    await pool!.request().query(`
      UPDATE dbo.CutClubMemberAccount SET AccessStatus='SUSPENDED';
      INSERT dbo.CutClubMemberAccessAudit(TenantId,AccountID,StaffUserID,Action,Reason)
      SELECT TenantId,AccountID,1,'SUSPEND',N'مراجعة إدارة' FROM dbo.CutClubMemberAccount;
    `);
    expect(await getCutClubSession(auth.sessionToken)).toMatchObject({linkStatus:'SUSPENDED',legacyClientId:null});
    expect(await loadCutClubWallet(auth.sessionToken)).toMatchObject({
      linkStatus:'SUSPENDED',coins:null,movements:null,ownedVouchers:null,
    });
    const balance=await pool!.request().query<{PointsBalance:number}>(`
      SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=7
    `);
    expect(balance.recordset[0]?.PointsBalance).toBe(225.75);
    await pool!.request().query(`UPDATE dbo.CutClubMemberAccount SET AccessStatus='ENABLED'`);
    expect((await loadCutClubWallet(auth.sessionToken))?.coins).toBe(225.75);
  });
  it('an incorrect tenant code cannot mint OTP or restore even a previously valid session',async()=>{
    const issued=await startCutClubOtp(inactiveClient,'LOGIN');
    const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
    expect(await getCutClubSession(auth.sessionToken)).not.toBeNull();
    process.env.CUT_CLUB_AUTH_TENANT_CODE='FOREIGN_TEST';
    try {
      expect(await getCutClubSession(auth.sessionToken)).toBeNull();
      await expect(startCutClubOtp(inactiveClient,'LOGIN'))
        .rejects.toThrow('CUT_CLUB_SCHEMA_NOT_READY');
      expect(provider.send).toHaveBeenCalledTimes(1);
    } finally {
      process.env.CUT_CLUB_AUTH_TENANT_CODE='CUT_SALON_TEST';
    }
  });
  it('one pending OTP can be consumed exactly once with two parallel verify requests',async()=>{
    const issued=await startCutClubOtp(inactiveClient,'LOGIN');
    const outcomes=await Promise.allSettled([
      verifyCutClubOtp(issued.pendingToken,'123456'),
      verifyCutClubOtp(issued.pendingToken,'123456'),
    ]);
    expect(outcomes.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    expect(outcomes.filter(x=>x.status==='rejected')).toHaveLength(1);
    const sessions=await pool!.request().query<{C:number}>(`SELECT COUNT(*) AS C FROM dbo.CutClubCustomerSession`);
    expect(sessions.recordset[0].C).toBe(1);
  });
  it('expired OTP cannot be verified and DRVO is never called',async()=>{
    const issued=await startCutClubOtp(inactiveClient,'LOGIN');
    await pool!.request().input('digest',mssql.Char(64),digestToken(issued.pendingToken)).query(`
      UPDATE dbo.CutClubOtpPending SET ExpiresAtUtc=DATEADD(SECOND,-1,SYSUTCDATETIME())
      WHERE TokenDigest=@digest
    `);
    await expect(verifyCutClubOtp(issued.pendingToken,'123456')).rejects.toThrow('OTP_EXPIRED_OR_USED');
    expect(provider.verify).not.toHaveBeenCalled();
  });
  it('invalid provider OTP, session logout and expiration all fail closed',async()=>{
    const issued=await startCutClubOtp(inactiveClient,'LOGIN');
    provider.verify.mockRejectedValueOnce(Error('INVALID_OTP'));
    await expect(verifyCutClubOtp(issued.pendingToken,'000000')).rejects.toThrow('INVALID_OTP');
    let rows=await pool!.request().query<{C:number}>(`SELECT COUNT(*) AS C FROM dbo.CutClubCustomerSession`);
    expect(rows.recordset[0].C).toBe(0);
    const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
    expect(await getCutClubSession(auth.sessionToken)).not.toBeNull();
    await logoutCutClubSession(auth.sessionToken);
    expect(await getCutClubSession(auth.sessionToken)).toBeNull();
    rows=await pool!.request().query<{C:number}>(`SELECT COUNT(*) AS C FROM dbo.CutClubCustomerSession WHERE RevokedAtUtc IS NOT NULL`);
    expect(rows.recordset[0].C).toBe(1);
  });
  it('default OFF retains ordinary OTP spend freshness before optional message schema exists',async()=>{
    vi.stubEnv('CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED','false');
    try{
      const shape=await pool!.request().query<{HasMethod:number;HasPending:number}>(`
        SELECT CASE WHEN COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthMethod') IS NOT NULL THEN 1 ELSE 0 END AS HasMethod,
               CASE WHEN OBJECT_ID(N'dbo.CutClubMessagePending',N'U') IS NOT NULL THEN 1 ELSE 0 END AS HasPending`);
      expect(shape.recordset[0]).toEqual({HasMethod:0,HasPending:0});
      const otp=await verifyCutClubOtp((await startCutClubOtp(inactiveClient,'LOGIN')).pendingToken,'123456');
      expect(await cutClubSessionMaySpend(otp.sessionToken)).toBe(true);
      await pool!.request().input('digest',mssql.Char(64),digestToken(otp.sessionToken)).query(`
        UPDATE dbo.CutClubCustomerSession SET CreatedAtUtc=DATEADD(DAY,-1,SYSUTCDATETIME()) WHERE TokenDigest=@digest`);
      expect(await cutClubSessionMaySpend(otp.sessionToken)).toBe(false);
    }finally{vi.unstubAllEnvs();}
  });
  it('message proof alone never grants spend age; exact browser lease, cancellation and replay are atomic',async()=>{
    // This file is explicitly restricted to a disposable localhost SQL fixture.
    const draft=await readFile('docs/cut-club-message-confirmation-draft/apply-schema.sql','utf8');
    await pool!.request().query(draft);await pool!.request().query(draft);
    vi.stubEnv('CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED','true');
    vi.stubEnv('CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE','201012345678');
    const provision=()=>({challengeId:randomUUID(),expiresAtUtc:new Date(Date.now()+110000).toISOString(),
      destinationPhone:'201012345678',message:'CUT CLUB: أؤكد تسجيل الدخول. طلب: '+'A'.repeat(32)});
    provider.startMessage.mockImplementation(async()=>provision());
    try{
      const first=await startCutClubMessageConfirmation(inactiveClient,'LOGIN');
      provider.consumeMessage.mockResolvedValue({status:'PENDING',verified:false});
      expect(await pollCutClubMessageConfirmation(first.pendingToken)).toEqual({status:'PENDING'});
      expect((await pool!.request().query<{C:number}>('SELECT COUNT(*) AS C FROM dbo.CutClubCustomerSession')).recordset[0].C).toBe(0);
      provider.consumeMessage.mockImplementation(async({phone,purpose}:{phone:string;purpose:string})=>({status:'VERIFIED',verified:true,phoneNormalized:phone,purpose}));
      const outcomes=await Promise.allSettled([pollCutClubMessageConfirmation(first.pendingToken),pollCutClubMessageConfirmation(first.pendingToken)]);
      const accepted=outcomes.filter(x=>x.status==='fulfilled'&&'sessionToken' in x.value);
      expect(accepted).toHaveLength(1);
      const answer=(accepted[0] as PromiseFulfilledResult<{sessionToken:string}>).value;
      expect(await getCutClubSession(answer.sessionToken)).not.toBeNull();
      expect(await cutClubSessionMaySpend(answer.sessionToken)).toBe(false);
      vi.stubEnv('CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED','false');
      expect(await cutClubSessionMaySpend(answer.sessionToken)).toBe(false);
      vi.stubEnv('CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED','true');
      expect((await pool!.request().query<{AuthMethod:string}>('SELECT AuthMethod FROM dbo.CutClubCustomerSession')).recordset[0].AuthMethod).toBe('WHATSAPP_MESSAGE');
      await expect(pollCutClubMessageConfirmation(first.pendingToken)).rejects.toThrow('MESSAGE_CONFIRMATION_EXPIRED_OR_USED');
      const otp=await verifyCutClubOtp((await startCutClubOtp(inactiveClient,'LOGIN')).pendingToken,'123456');
      expect(await cutClubSessionMaySpend(otp.sessionToken)).toBe(true);

      const cancelled=await startCutClubMessageConfirmation(inactiveClient,'LOGIN');
      let finish!: (value:unknown)=>void;
      let entered!:()=>void;
      const enteredProvider=new Promise<void>(resolve=>{entered=resolve;});
      provider.consumeMessage.mockImplementationOnce(async({phone,purpose}:{phone:string;purpose:string})=>{
        const delayed=new Promise(resolve=>{finish=resolve;});entered();await delayed;
        return {status:'VERIFIED',verified:true,phoneNormalized:phone,purpose};
      });
      const waiting=pollCutClubMessageConfirmation(cancelled.pendingToken);
      const observed=waiting.catch(e=>e);
      await enteredProvider;
      await cancelCutClubMessageConfirmation(cancelled.pendingToken);
      finish(true);
      expect((await observed).message).toBe('MESSAGE_CONFIRMATION_EXPIRED_OR_USED');
      expect((await pool!.request().query<{C:number}>('SELECT COUNT(*) AS C FROM dbo.CutClubCustomerSession')).recordset[0].C).toBe(2);
      await expect(pollCutClubMessageConfirmation(cancelled.pendingToken)).rejects.toThrow('MESSAGE_CONFIRMATION_EXPIRED_OR_USED');
    }finally{vi.unstubAllEnvs();}
  });

});
