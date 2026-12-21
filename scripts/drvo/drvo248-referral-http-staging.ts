#!/usr/bin/env npx tsx
/**
 * Authenticated HTTP staging acceptance for CUT Referral 50/20 and POS UUID.
 *
 * Creates a uniquely named disposable salon via official onboarding, opens its
 * own business day and shift, authenticates through /api/auth/login, makes real
 * paid POST /api/sales requests, replays them, and uses the AUDITED refund route.
 * Then purges the disposable tenant and verifies there is no residual money.
 *
 * Never uses CUT real clients or payment gateways. Last132_agent/drvo_agent
 * only, strictly localhost HTTP, no .env files and no production credentials.
 *
 * This is staging evidence, NOT independent approval or a browser UX test.
 */
import Module from 'module';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import mssql from 'mssql';
import { spawn, type ChildProcess } from 'node:child_process';

const loader = Module as unknown as {
  _load: (name: string, parent: unknown, isMain: boolean) => unknown;
};
const original = loader._load;
loader._load = function allowServerOnly(name, parent, isMain) {
  if (name === 'server-only') return {};
  return original.call(loader, name, parent, isMain);
};

const DB = 'last132_agent';
const LOGIN = 'drvo_agent';
const BASE = 'http://127.0.0.1:5521';
// Next.js reports a loopback request's nextUrl.origin as localhost, and the admin and POS
// JSON routes compare the Origin header with it, so a same-origin browser call carries this.
const SAME_ORIGIN = 'http://localhost:5521';
const MARKER = 'CUT248-HTTP-' + crypto.randomBytes(6).toString('hex').toUpperCase();
const PHONE = '010' + String(crypto.randomInt(10000000, 99999999));
const voucherPilot = process.env.DRVO_DYNAMIC_VOUCHER_HTTP_TEST === '1';
const creditAwardPilot = process.env.DRVO_DYNAMIC_CREDIT_AWARD_HTTP_TEST === '1';
const creditSpendPilot = process.env.DRVO_DYNAMIC_CREDIT_SPEND_HTTP_TEST === '1';
const coinAwardPilot = process.env.DRVO_DYNAMIC_COIN_AWARD_HTTP_TEST === '1';
if(coinAwardPilot&&!creditAwardPilot)throw Error('COIN_AWARD_REQUIRES_PRIOR_CREDIT_AWARD_PILOT');
if(creditSpendPilot&&!creditAwardPilot)throw Error('CREDIT_SPEND_REQUIRES_AWARD_PILOT');
if(creditAwardPilot&&!voucherPilot)throw Error('CREDIT_AWARD_REQUIRES_SYNTHETIC_VOUCHER_PILOT_SCOPE');

// Typed as string so the defensive production check survives the staging contract's narrowing.
const PRODUCTION_DB: string = 'last132';

function check(value: unknown, label: string): asserts value {
  if (!value) throw new Error('CUT-248-HTTP E2E FAILED: ' + label);
  console.log('PASS: ' + label);
}
function setStagingEnv() {
  // Next dev may load development-specific dotenv files as well. Refuse them
  // before any module caches a database configuration or opens a connection.
  check(['.env','.env.local','.env.development','.env.development.local',
    '.env.production','.env.production.local'].every(file=>!existsSync(file)),
    'local dotenv files refused before staging bootstrap');
  check(process.env.DRVO_REFERRAL_HTTP_TEST==='1' &&
    process.env.DB_SERVER==='127.0.0.1' && process.env.DB_PORT==='14330' &&
    process.env.DB_DATABASE===DB && process.env.DB_USER===LOGIN &&
    process.env.CLOUD_DB_SERVER==='127.0.0.1' && process.env.CLOUD_DB_PORT==='14330' &&
    process.env.CLOUD_DB_NAME===DB && process.env.CLOUD_DB_USER===LOGIN,
    'explicit staging-only HTTP test contract');
  // The app has independent local/cloud pools. Verify every effective target,
  // not just the explicit mssql pool used by this acceptance script.
  const localTargets = { LOCAL_DB_SERVER:'127.0.0.1', LOCAL_DB_PORT:'14330',
    LOCAL_DB_NAME:DB, LOCAL_DB_USER:LOGIN };
  check(Object.entries(localTargets).every(([key,expected])=>
    !process.env[key] || process.env[key]===expected), 'conflicting local SQL target refused');
  check(['BOOKING_V2_USE_TRUSTED_CONNECTION','DB_TRUSTED_CONNECTION','LOCAL_DB_TRUSTED_CONNECTION']
    .every(key=>!['1','true','yes','on'].includes((process.env[key]||'').trim().toLowerCase())),
    'alternate trusted SQL authentication refused');
  const secret = process.env.DRVO_STAGING_DB_PASSWORD;
  check(secret, 'protected staging secret configured');
  check(process.env.DB_DATABASE !== PRODUCTION_DB &&
    process.env.CLOUD_DB_NAME !== PRODUCTION_DB, 'production env refused');
  Object.assign(process.env, {
    DB_SERVER: '127.0.0.1', DB_PORT: '14330', DB_DATABASE: DB,
    DB_USER: LOGIN, DB_PASSWORD: secret,
    DB_ENCRYPT: 'false', DB_TRUST_SERVER_CERTIFICATE: 'true',
    CLOUD_DB_SERVER: '127.0.0.1', CLOUD_DB_PORT: '14330',
    CLOUD_DB_NAME: DB, CLOUD_DB_USER: LOGIN, CLOUD_DB_PASSWORD: secret,
    CLOUD_DB_ENCRYPT: 'false', CLOUD_DB_TRUST_CERT: 'true',
    LOCAL_DB_SERVER:'127.0.0.1', LOCAL_DB_PORT:'14330', LOCAL_DB_NAME:DB,
    LOCAL_DB_USER:LOGIN, LOCAL_DB_PASSWORD:secret,
    LOCAL_DB_ENCRYPT:'false', LOCAL_DB_TRUST_CERT:'true',
    SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
    SESSION_COOKIE_SECURE: 'false',
    DRVO_FORCE_POS_PATH: 'extracted',
    POS_REFERRAL_CHECKOUT_ENABLED: 'true',
    POS_REFERRAL_REDEEM_ENABLED: 'true',
    POS_REFERRAL_REVERSAL_ENABLED: 'true',
    POS_SALE_IDEMPOTENCY_ENABLED: 'true',
    NEXT_PUBLIC_POS_SALE_IDEMPOTENCY_ENABLED: 'true',
    WHATSAPP_INTEGRATION_ENABLED: 'false',
    WHATSAPP_SALE_ENABLED: 'false',
    WHATSAPP_EMPLOYEE_SALE_ENABLED: 'false',
    WHATSAPP_FIRST_TIME_ENABLED: 'false',
    WHATSAPP_CAMPAIGNS_ENABLED: 'false',
    DECEMBER_EXAM_STAGING_CHECKOUT_ENABLED: 'false',
    DECEMBER_EXAM_STAGING_REFERRAL_ENABLED: 'false',
    CUT_CLUB_PERMANENT_REFERRALS_ENABLED: 'false',
    CUT_CLUB_HISTORICAL_REFERRAL_ACTIVATION_ENABLED: 'false',
  });
  return {
    server: '127.0.0.1', port: 14330, database: DB, user: LOGIN,
    password: secret, options: {
      encrypt: false, trustServerCertificate: true, enableArithAbort: true,
    }, requestTimeout: 120000,
  } satisfies mssql.config;
}
async function assertIdentity(pool: mssql.ConnectionPool) {
  const id = await pool.request().query('SELECT DB_NAME() AS Db, SUSER_SNAME() AS LoginName;');
  check(id.recordset.length===1 && id.recordset[0]?.Db === DB &&
    String(id.recordset[0]?.LoginName).toLowerCase() === LOGIN,
  'dedicated SQL staging DB and user checked before any mutation');
}
function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
async function http(uri: string, opts?: RequestInit): Promise<Response> {
  return fetch(BASE + uri, { ...opts, signal: AbortSignal.timeout(120000) });
}
function asJson(method: string, body: unknown, cookie?: string): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  };
}
async function requireStatus(r: Response, status: number, label: string) {
  const data = await r.json() as Record<string, unknown>;
  check(r.status === status, label + ' status expected ' + status +
    ', received ' + r.status + ', code=' + String(data.code ?? data.error ?? 'none'));
  return data;
}

async function main(): Promise<void> {
  const config = setStagingEnv();
  const pool = await mssql.connect(config);
  let tenantCode: string | null = null;
  let app: ChildProcess | null = null;
  let smokeIds: number[] = [];
  const smokeRequestIds = new Set<string>();
  const smokeCashIds = new Set<string>();
  const smokeLoyaltyIds = new Set<number>();
  const smokeLoyaltyLedgerIds = new Set<number>();
  let testTenantId = '';
  let branchId = 0;
  try {
    await assertIdentity(pool);
    const { getPool } = await import('../../src/lib/db');
    await assertIdentity(await getPool());
    const { parsePublicSignupInput, buildOnboardingRequest } =
      await import('../../src/platform/publicSignup/service');
    const { findIndustryPack } = await import('../../src/packs');
    const { onboardBusiness, defaultOnboardingDeps } =
      await import('../../src/platform/onboarding/wizard/coordinator');
    const { saveEmployeeBranchWeeklySchedule } =
      await import('../../src/lib/hr/employeeBranchScheduleSave');
    const { getOpenBusinessDay, openBusinessDay, getBranchBusinessDate } =
      await import('../../src/lib/branch/businessDay');
    const { openShift } = await import('../../src/lib/branch/shiftSession');
    const { computeInvoiceItemsTotals } =
      await import('../../src/lib/sales/service-line-totals');
    const { resolveSplitPaymentConfig } =
      await import('../../src/lib/clearingMethod');

    const publicInput = parsePublicSignupInput({
      industry: 'salon', needs: ['booking'],
      contactName: MARKER + '-OWNER',
      businessName: MARKER, phone: PHONE,
      password: 'Staging!'+crypto.randomBytes(18).toString('hex'), startMode: 'demo',
    });
    const req = buildOnboardingRequest(publicInput);
    const candidateCode=req.business.tenantCode;
    check(/^DRVO_[A-F0-9]{10}$/i.test(candidateCode) && candidateCode !== 'CASHER_BOOT' && req.owner.password &&
      req.employees.length > 0 && req.business.businessName===MARKER, 'unique disposable staging tenant definition');
    const existing=await pool.request().input('code',mssql.NVarChar(64),candidateCode)
      .input('login',mssql.NVarChar(200),req.owner.loginName)
      .query(`SELECT (SELECT COUNT(*) FROM dbo.Tenant WHERE Code=@code) AS Tenants,
        (SELECT COUNT(*) FROM dbo.TblUser WHERE loginName=@login) AS Users;`);
    check(Number(existing.recordset[0]?.Tenants)===0 && Number(existing.recordset[0]?.Users)===0,
      'synthetic tenant and owner login were absent before provisioning');
    tenantCode=candidateCode;
    req.subscription = { planCode: 'starter', status: 'active' };
    const actorR = await pool.request().query(
      'SELECT TOP 1 UserID FROM dbo.TblUser WHERE ISNULL(isDeleted,0)=0 ORDER BY UserID');
    check(actorR.recordset.length === 1, 'staging onboarding actor available');
    const actor = { actorUserId: Number(actorR.recordset[0].UserID),
      actorUserName: 'cut248-http-smoke' };
    const result = await onboardBusiness(req, actor, defaultOnboardingDeps(findIndustryPack));
    check(result.complete, 'official salon onboarding completed');
    testTenantId = String(result.core.tenantId);
    const branchCode = String(result.core.branchCode);
    const branchR = await pool.request()
      .input('tenant', mssql.UniqueIdentifier, testTenantId)
      .input('code', mssql.NVarChar(30), branchCode)
      .query('SELECT LegacyBranchId AS BranchID FROM dbo.Location WHERE TenantId=@tenant AND BranchCode=@code');
    check(branchR.recordset.length === 1, 'tenant owns its synthetic branch');
    branchId = Number(branchR.recordset[0].BranchID);
    check(Number.isSafeInteger(branchId)&&branchId>0,'synthetic branch identity verified');
    console.log('CUT248_SYNTHETIC_SCOPE',JSON.stringify({marker:MARKER,tenantCode,testTenantId,branchId}));

    const ownerR = await pool.request()
      .input('tenant', mssql.UniqueIdentifier, testTenantId)
      .query(`SELECT TOP 1 m.LegacyUserId AS UserID
        FROM dbo.TenantMembership m
        JOIN dbo.TblUser u ON u.UserID=m.LegacyUserId
        WHERE m.TenantId=@tenant ORDER BY m.LegacyUserId DESC;`);
    check(ownerR.recordset.length > 0, 'synthetic tenant has its own owner');
    const userId = Number(ownerR.recordset[0].UserID);
    const shiftR = await pool.request().query(
      'SELECT TOP 1 ShiftID FROM dbo.TblShift ORDER BY ShiftID');
    check(shiftR.recordset.length > 0, 'staging shift template exists');
    const shiftId = Number(shiftR.recordset[0].ShiftID);
    const ctx = {
      userId, branchId, branchCode, branchName: req.branches[0].branchName,
      shortName: null, timeZone: 'Africa/Cairo',
      businessDayCutoffTime: '04:00',
      canOperate: true, canViewReports: true, canSwitch: true,
    };
    const workDate = getBranchBusinessDate(ctx);
    const day = await getOpenBusinessDay(branchId) ??
      await openBusinessDay(ctx, workDate);
    check(day.branchId === branchId && day.status, 'disposable branch operational day OPEN');
    const shift = await openShift(ctx, userId, shiftId);
    check(shift.status && shift.branchId === branchId &&
      shift.businessDayId === day.id, 'synthetic owner shift OPEN');

    const empR = await pool.request()
      .input('tenant', mssql.UniqueIdentifier, testTenantId)
      .input('name', mssql.NVarChar(200), req.employees[0].name)
      .query('SELECT EmpID FROM dbo.TblEmp WHERE TenantId=@tenant AND EmpName=@name');
    check(empR.recordset.length === 1, 'synthetic barber belongs to tenant');
    const empId = Number(empR.recordset[0].EmpID);

    // The onboarding team stage uses today's UTC date for new assignments,
    // while the POS operates on Africa/Cairo's 04:00 business-day cutoff.
    // Before 04:00 Cairo, a just-onboarded barber can be effective *tomorrow*
    // relative to the open POS business day. Correct the fixture's existing
    // assignment (not the sale authorization guard) for this synthetic tenant.
    const assignment = await pool.request()
      .input('tenant', mssql.UniqueIdentifier, testTenantId)
      .input('empId', mssql.Int, empId)
      .input('branchId', mssql.Int, branchId)
      .query(`
        SELECT ea.ID, CONVERT(varchar(10), ea.EffectiveFrom, 120) AS EffectiveFrom
        FROM dbo.TblEmpBranchAssignment ea
        JOIN dbo.TblEmp e ON e.EmpID=ea.EmpID AND e.TenantId=@tenant
        JOIN dbo.Location l ON l.LegacyBranchId=ea.BranchID AND l.TenantId=@tenant
        WHERE ea.EmpID=@empId AND ea.BranchID=@branchId AND ea.IsActive=1
          AND ea.EffectiveTo IS NULL;
      `);
    check(assignment.recordset.length===1,
      'onboarding created exactly one active tenant-owned barber branch assignment');
    const assignmentFrom = String(assignment.recordset[0].EffectiveFrom);
    if (assignmentFrom > day.newDay) {
      const adjusted = await pool.request()
        .input('tenant', mssql.UniqueIdentifier, testTenantId)
        .input('empId', mssql.Int, empId)
        .input('branchId', mssql.Int, branchId)
        .input('id', mssql.Int, Number(assignment.recordset[0].ID))
        .input('date', mssql.Date, day.newDay)
        .query(`
          UPDATE ea SET EffectiveFrom=@date
          FROM dbo.TblEmpBranchAssignment ea
          JOIN dbo.TblEmp e ON e.EmpID=ea.EmpID AND e.TenantId=@tenant
          JOIN dbo.Location l ON l.LegacyBranchId=ea.BranchID AND l.TenantId=@tenant
          WHERE ea.ID=@id AND ea.EmpID=@empId AND ea.BranchID=@branchId
            AND ea.IsActive=1 AND ea.EffectiveTo IS NULL AND ea.EffectiveFrom>@date;
        `);
      check(adjusted.rowsAffected.reduce((a,b)=>a+b,0)===1,
        'synthetic barber assignment aligned with cutoff-aware business day');
    }
    const { isEmployeeEligibleForBranchBookings } =
      await import('../../src/lib/branch/bookingQueueOwnership');
    check(await isEmployeeEligibleForBranchBookings({
      empId, branchId, operationalDate: day.newDay,
      requireCanReceiveBookings: false,
    }), 'actual POS barber assignment guard approves synthetic branch and business date');

    await saveEmployeeBranchWeeklySchedule({
      empId, branchId, effectiveFrom: workDate, skipPayrollCheck: true,
      cells: Array.from({ length: 7 }, (_, dayOfWeek) => ({
        dayOfWeek, isWorking: true, startTime: '00:00',
        endTime: '23:59', canReceiveBookings: true,
      })),
    });
    const serviceR = await pool.request()
      .input('tenant', mssql.UniqueIdentifier, testTenantId)
      .query(`
        SELECT TOP 1 p.ProID, p.SPrice1 AS Price, ISNULL(p.Bonus,0) AS Bonus
        FROM dbo.TblPro p
        LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
        WHERE p.TenantId=@tenant AND ISNULL(p.isDeleted,0)=0 AND p.SPrice1>0
          AND LOWER(LTRIM(RTRIM(ISNULL(c.CatType, N''))))<>N'pro'
          AND LOWER(LTRIM(RTRIM(ISNULL(p.ProType, N'')))) NOT IN (N'pro',N'product')
        ORDER BY p.ProID;
      `);
    check(serviceR.recordset.length === 1, 'tenant has active, priced barber service');
    const proId = Number(serviceR.recordset[0].ProID);
    const price = Number(serviceR.recordset[0].Price);
    const bonus = Number(serviceR.recordset[0].Bonus);
    check(price > 0 && Number.isFinite(price) && Number.isFinite(bonus),
      'real service catalog price and bonus valid');
    const splitCfg = await resolveSplitPaymentConfig(pool);
    const methodR = await pool.request()
      .input('tenant', mssql.UniqueIdentifier, testTenantId)
      .input('clearing', mssql.Int, splitCfg.clearingMethodId)
      .query('SELECT TOP 1 PaymentID FROM dbo.TblPaymentMethods WHERE TenantId=@tenant AND PaymentID<>@clearing ORDER BY PaymentID');
    check(methodR.recordset.length === 1, 'payment method available');
    const method = Number(methodR.recordset[0].PaymentID);

    const clientIds: number[] = [];
    for (const suffix of ['REFERRER','REFERRED','REFERRED_CONCURRENT',...(coinAwardPilot?['REFERRED_COINS']:[])]) {
      const customer = await pool.request()
        .input('tenant', mssql.UniqueIdentifier, testTenantId)
        .input('name', mssql.NVarChar(60), MARKER + '-' + suffix)
        .query(`INSERT INTO dbo.TblClient (TenantId,Name,Notes,RegisterDate)
          OUTPUT INSERTED.ClientID AS ClientID
          VALUES (@tenant,@name,N'CUT248-HTTP-SYNTHETIC',CAST(GETDATE() AS date));`);
      const id = Number(customer.recordset[0]?.ClientID);
      check(Number.isSafeInteger(id) && id>0, 'synthetic client row created');
      clientIds.push(id);
    }
    const [referrer, referred, referredConcurrent, referredCoins] = clientIds;

    // The existing synthetic staging tenant is the only admitted financial scope.
    if(voucherPilot){
      Object.assign(process.env,{
        REFERRAL_PROGRAM_DRAFTS_ENABLED:'true',REFERRAL_PROGRAM_LIFECYCLE_ENABLED:'true',
        REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED:'true',REFERRAL_POS_PREVIEW_ORIGIN:SAME_ORIGIN,
        REFERRAL_STAGING_VOUCHER_PILOT:'1',
        REFERRAL_STAGING_CREDIT_AWARD_PILOT:creditAwardPilot?'1':'0',
        REFERRAL_STAGING_CREDIT_SPEND_PILOT:creditSpendPilot?'1':'0',
        REFERRAL_STAGING_COIN_AWARD_PILOT:coinAwardPilot?'1':'0',
        REFERRAL_STAGING_VOUCHER_PILOT_SCOPE:testTenantId.toLowerCase()+':'+branchId,
        REFERRAL_STAGING_VOUCHER_PILOT_UNTIL:new Date(Date.now()+3600000).toISOString(),
        REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT:'0',REFERRAL_DISPOSABLE_DYNAMIC_CREDIT:'0',
        REFERRAL_DISPOSABLE_DYNAMIC_COINS:'0',
      });
    }
    // Authenticated requests run through real Next.js route handlers,
    // signed staff cookie, tenant resolution, branch and open-shift gates.
    app = spawn(process.execPath, [
      'node_modules/next/dist/bin/next','dev','--webpack',
      '--hostname','127.0.0.1','--port','5521',
    ], { env: { ...process.env, NEXT_TELEMETRY_DISABLED:'1' },
      detached:true, stdio: ['ignore','pipe','pipe'] });
    app.stdout?.on('data', () => {});
    // Do not log child output: request/session and local DB diagnostics may contain sensitive data.
    app.stderr?.on('data', () => {});
    let ready = false;
    for (let attempt=0;attempt<90;attempt++) {
      check(app.exitCode===null, 'local HTTP server still active');
      try {
        const ping=await fetch(BASE+'/api/auth/login',{
          signal:AbortSignal.timeout(2000)});
        if(ping.ok){ready=true;break;}
      } catch { /* server starting */ }
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
    check(ready, 'staging HTTP server listening only on localhost');
    const anonymous = await http('/api/pos/referrals/wallet?clientId='+referrer);
    check(anonymous.status===401 || anonymous.status===403,
      'anonymous wallet request denied');
    const oldPublic = await http('/api/public/client/referral?clientId='+referrer);
    check(oldPublic.status===403, 'legacy unauthenticated referral endpoint denied');

    const login=await http('/api/auth/login',asJson('POST',{
      loginName:req.owner.loginName,password:req.owner.password }));
    const cookie=(login.headers.get('set-cookie')||'').split(';')[0];
    check(login.ok && cookie.startsWith('pos_session='),
      'synthetic owner successfully logged in with signed staff session');

    // Record every generated key before dispatch, including a lost HTTP
    // response or a failed assertion. Cleanup must not depend on HTTP success.
    function rememberRequestId(){
      const key=crypto.randomUUID();
      smokeRequestIds.add(key);
      return key;
    }
    function salePayload(customerId: number, type: 'plain'|'first'|'reward',
      code?: string, voucherId?: number, rateOverride?: number) {
      const rate = rateOverride ?? (type==='first'?50:type==='reward'?20:0);
      const calculated=computeInvoiceItemsTotals([
        {sPrice:price,qty:1,bonus,discountPercent:0,discountValue:0},
      ],{discountPercent:rate});
      return {
        requestId:rememberRequestId(),
        clientId: customerId,
        ...(code?{referralCode:code}:{}),
        ...(voucherId?{referralVoucherId:voucherId}:{}),
        items:[{
          proId,empId,sPrice:price,bonus,qty:1,dis:0,disVal:0,
          sPriceAfterDis:calculated.grandTotal,notes:MARKER,
        }],
        subTotal:calculated.subTotal,
        dis:0,disVal:0,grandTotal:calculated.grandTotal,
        totalBonus:calculated.totalBonus,totalQty:1,
        paymentMethodId:method,
        paymentAllocations:[{paymentMethodId:method,amount:calculated.grandTotal}],
        payCash:calculated.grandTotal,payVisa:0,notes:MARKER,notes2:MARKER,
      };
    }
    // Exact synthetic invoice-side effects, including cashier money and stock.
    // Compare snapshots around a replay: counts and amounts MUST be identical.
    async function rememberCash(invoiceId?:number) {
      // Capture durable row identities while ownership still exists, before
      // refund/purge can remove the sale UUID tombstone or reuse an invoice ID.
      const req=pool.request().input('branch',mssql.Int,branchId)
        .input('tenant',mssql.UniqueIdentifier,testTenantId);
      if(invoiceId!==undefined)req.input('invoice',mssql.Int,invoiceId);
      const found=await req.query(`SELECT CONVERT(varchar(24),m.ID) AS CashID
        FROM dbo.TblCashMove m
        WHERE m.BranchID=@branch
          AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=m.BranchID AND l.TenantId=@tenant)
          AND NOT EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=m.BranchID AND l.TenantId<>@tenant)
          ${invoiceId===undefined?'':'AND m.invID=@invoice'};`);
      for(const row of found.recordset){
        const id=String(row.CashID);
        check(/^[1-9][0-9]{0,18}$/.test(id),'valid synthetic cash identity');
        smokeCashIds.add(id);
      }
    }
    async function invoiceEffects(invoiceId: number) {
      await rememberCash(invoiceId);
      const q=await pool.request().input('id',mssql.Int,invoiceId).query(`
        SELECT
          (SELECT COUNT(*) FROM dbo.TblinvServHead
            WHERE invID=@id AND invType=N'مبيعات') AS InvoiceHeads,
          (SELECT COUNT(*) FROM dbo.TblinvServDetail
            WHERE invID=@id AND invType=N'مبيعات') AS InvoiceLines,
          (SELECT COUNT(*) FROM dbo.TblinvServPayment
            WHERE invID=@id AND invType=N'مبيعات') AS PaymentRows,
          (SELECT ISNULL(SUM(PayValue),0) FROM dbo.TblinvServPayment
            WHERE invID=@id AND invType=N'مبيعات') AS PaymentValue,
          (SELECT COUNT(*) FROM dbo.TblCashMove
            WHERE invID=@id AND invType=N'مبيعات') AS CashRows,
          (SELECT m.* FROM dbo.TblCashMove m
            WHERE m.invID=@id AND m.invType=N'مبيعات'
            FOR JSON PATH, INCLUDE_NULL_VALUES) AS CashLedgerJson,
          (SELECT COUNT(*) FROM dbo.TblInventoryMovement
            WHERE ReferenceType=N'SALE_INVOICE'
              AND ReferenceID=N'مبيعات:' + CONVERT(nvarchar(24),@id)) AS StockRows,
          (SELECT ISNULL(SUM(QuantityDelta),0) FROM dbo.TblInventoryMovement
            WHERE ReferenceType=N'SALE_INVOICE'
              AND ReferenceID=N'مبيعات:' + CONVERT(nvarchar(24),@id)) AS StockDelta,
          (SELECT COUNT(*) FROM dbo.TblPosSaleRequest
            WHERE InvID=@id AND InvType=N'مبيعات') AS RequestRows;
      `);
      return q.recordset[0] as Record<string,unknown>;
    }
    async function tenantClientSaleCount(clientId:number) {
      const q=await pool.request()
        .input('tenant',mssql.UniqueIdentifier,testTenantId)
        .input('client',mssql.Int,clientId)
        .query(`SELECT COUNT(*) AS SaleCount
          FROM dbo.TblinvServHead h
          JOIN dbo.Location l ON l.LegacyBranchId=h.BranchID
          WHERE l.TenantId=@tenant AND h.ClientID=@client
            AND h.invType=N'مبيعات';`);
      return Number(q.recordset[0].SaleCount);
    }
    async function postSale(payload: ReturnType<typeof salePayload>, label: string) {
      const first=await requireStatus(
        await http('/api/sales',asJson('POST',payload,cookie)),201,label+' creates invoice');
      const id=Number(first.invID);
      check(Number.isSafeInteger(id) && id>0,'invoice ID persisted: '+label);
      smokeIds.push(id);
      const beforeReplay=await invoiceEffects(id);
      check(Number(beforeReplay.InvoiceHeads)===1 &&
        Number(beforeReplay.RequestRows)===1 &&
        Number(beforeReplay.PaymentRows)>=1,
        label+' original invoice has one header, one UUID and payment rows');
      const replay=await requireStatus(
        await http('/api/sales',asJson('POST',payload,cookie)),200,label+' same UUID replay');
      check(Number(replay.invID)===id && replay.replayed===true,
        label+' replay never inserts another invoice');
      const afterReplay=await invoiceEffects(id);
      // The ledger itself, not just its row count, must remain identical
      // (a replay must not change the signed cash values).
      check(JSON.stringify(afterReplay)===JSON.stringify(beforeReplay),
        label+' replay preserves invoice, payments, cashier cash and stock ledgers');
      const hashChanged={...payload,notes:payload.notes+'-CHANGED'};
      const conflicted=await requireStatus(
        await http('/api/sales',asJson('POST',hashChanged,cookie)),409,
        label+' changed payload is rejected');
      check(conflicted.code==='IDEMPOTENCY_CONFLICT',
        label+' retry hash and session are bound');
      const sqlRow=await pool.request()
        .input('id',mssql.Int,id)
        .query(`SELECT h.GrandTotal,h.Payment,h.PayDue,
          (SELECT ISNULL(SUM(p.PayValue),0) FROM dbo.TblinvServPayment p
           WHERE p.invID=h.invID AND p.invType=h.invType) AS PaymentRows,
          (SELECT COUNT(*) FROM dbo.TblPosSaleRequest r
           WHERE r.InvID=h.invID AND r.InvType=h.invType) AS RequestRows
           FROM dbo.TblinvServHead h
           WHERE h.invID=@id AND h.invType=N'مبيعات';`);
      const row=sqlRow.recordset[0];
      check(row && money(Number(row.GrandTotal))===payload.grandTotal &&
        money(Number(row.Payment))===payload.grandTotal &&
        money(Number(row.PaymentRows))===payload.grandTotal &&
        Number(row.RequestRows)===1,'paid invoice/payment/key match from actual SQL: '+label);
      return id;
    }
    type RaceOutcome={status:number;data:Record<string,unknown>};
    async function concurrentSales(label:string,payloads:ReturnType<typeof salePayload>[]):Promise<RaceOutcome[]>{
      // Never end the fixture while a peer HTTP request is still running.
      // No retry here: acceptance continues to require the original 200/201
      // or 201/409 pair, not eventual success after a repeated submission.
      const started=Date.now();
      const outcomes=await Promise.allSettled(payloads.map(async payload=>{
        const r=await http('/api/sales',asJson('POST',payload,cookie));
        const data=await r.json() as Record<string,unknown>;
        return {status:r.status,data};
      }));
      const knownCodes=new Set([
        'TREASURY_BUSY','IDEMPOTENCY_CONFLICT','IDEMPOTENCY_INCONSISTENT',
        'IDEMPOTENCY_SCHEMA_UNAVAILABLE','REFERRAL_NOT_ELIGIBLE','REFERRAL_CHECKOUT_FAILED',
        'REFERRAL_DISCOUNT_CONFLICT','NO_OPEN_SHIFT','NO_OPEN_BUSINESS_DAY',
        'BRANCH_NOT_FOUND','BUSINESS_DAY_CLOSED','SHIFT_CLOSED','OPERATIONAL_WRITE_BUSY',
      ]);
      function safeCategory(data:Record<string,unknown>){
        if(typeof data.code==='string'&&knownCodes.has(data.code))return data.code;
        const msg=typeof data.error==='string'?data.error:'';
        if(/deadlock|deadlocked|1205/i.test(msg))return 'SQL_DEADLOCK';
        if(/timeout|timed out|ETIMEOUT|1222/i.test(msg))return 'SQL_OR_REQUEST_TIMEOUT';
        if(msg.includes('الخزينة مشغولة'))return 'ALLOCATOR_BUSY_MESSAGE';
        return msg?'OTHER_ERROR':'NONE';
      }
      console.log('CUT248_CONCURRENT_HTTP_OUTCOME',JSON.stringify({
        label,durationMs:Date.now()-started,
        outcomes:outcomes.map((result,index)=>result.status==='fulfilled'?{
          index,status:result.value.status,category:safeCategory(result.value.data),
          replayed:result.value.data.replayed===true,
          validInvoiceId:Number.isSafeInteger(Number(result.value.data.invID))&&Number(result.value.data.invID)>0,
        }:{index,status:'transport-or-response-error',
          category:result.reason instanceof Error&&['TimeoutError','AbortError','SyntaxError'].includes(result.reason.name)?result.reason.name:'OTHER'}),
      }));
      // Independent SQL evidence is scoped to only these synthetic request
      // keys. No response body, SQL text, cookie, fingerprint or customer data.
      const q=pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
        .input('branch',mssql.Int,branchId);
      const keys=[...new Set(payloads.map(x=>x.requestId))];
      keys.forEach((key,index)=>q.input('k'+index,mssql.UniqueIdentifier,key));
      const persisted=await q.query(`SELECT
        COUNT(*) AS RequestRows,
        ISNULL(SUM(CASE WHEN r.Status=N'COMMITTED' THEN 1 ELSE 0 END),0) AS Committed,
        ISNULL(SUM(CASE WHEN r.Status=N'PENDING' THEN 1 ELSE 0 END),0) AS Pending,
        COUNT(h.invID) AS OwnedInvoiceRows
        FROM dbo.TblPosSaleRequest r
        LEFT JOIN dbo.TblinvServHead h ON h.invID=r.InvID AND h.invType=r.InvType AND h.BranchID=@branch
        WHERE r.TenantId=@tenant AND r.RequestID IN (${keys.map((_,i)=>'@k'+i).join(',')});`);
      console.log('CUT248_CONCURRENT_SQL_OUTCOME',JSON.stringify({label,...persisted.recordset[0]}));
      check(outcomes.every(x=>x.status==='fulfilled'),label+' both HTTP requests completed');
      return outcomes.map(x=>(x as PromiseFulfilledResult<RaceOutcome>).value);
    }
    async function refund(invoiceId:number,label:string) {
      await rememberCash(invoiceId);
      const r=await requireStatus(
        await http('/api/sales/'+invoiceId,
          asJson('DELETE',{reason:'Synthetic CUT248 staging HTTP E2E refund'},cookie)),
        200,label+' audited refund');
      check(r.success===true && Number(r.auditId)>0,
        label+' audit record committed');
      const gone=await pool.request().input('id',mssql.Int,invoiceId)
        .query(`SELECT COUNT(*) AS cnt FROM dbo.TblinvServHead
          WHERE invID=@id AND invType=N'مبيعات';`);
      check(Number(gone.recordset[0].cnt)===0,label+' paid invoice removed');
      await rememberCash(invoiceId); // retained reversal rows have their own IDs
      return r;
    }

    const ownerSale=salePayload(referrer,'plain');
    const ownerInvoice=await postSale(ownerSale,'referrer first visit');

    if(voucherPilot){
      const admin='/api/admin/cut-club/referrals/programs';
      const sameOrigin=(body:unknown):RequestInit=>({
        method:'POST',headers:{'content-type':'application/json',cookie,origin:SAME_ORIGIN},
        body:JSON.stringify(body),
      });
      const saved=await requireStatus(await http(admin,sameOrigin({
        programId:null,expectedVersion:0,name:MARKER,
        rules:{priority:100,startsAtUtc:null,endsAtUtc:new Date(Date.now()+3600000).toISOString(),
          timeZone:'Africa/Cairo',inviteeAudience:'NEW',inactiveDays:90,referrerSegments:[],inviteeSegments:[],
          branchIds:[branchId],serviceIds:[proId],minimumInvoiceMinor:1,friendDiscountBps:4000,
          reward:{kind:'PER_REFERRAL',unit:'VOUCHER_BPS',amount:3000}},
      })),201,'dynamic program saved through authenticated admin');
      const draft=saved.draft as {programId:string;version:number};
      check(draft?.version===1 && typeof draft.programId==='string','exact program draft version returned');
      const lifecycle=await requireStatus(await http(admin+'/lifecycle',sameOrigin({
        programId:draft.programId,expectedRevision:0,programVersion:1,action:'APPROVE',
      })),201,'dynamic program approved through authenticated admin');
      check(lifecycle.phase==='IN_WINDOW','program in active window');
      const codes=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
        .input('client',mssql.Int,referrer).query(`SELECT Code FROM dbo.TblReferralCustomerCode
        WHERE TenantId=@tenant AND ReferrerClientID=@client AND ActivatedAtUtc IS NOT NULL;`);
      check(codes.recordset.length===1,'synthetic owner has active referral code');
      const code=String(codes.recordset[0].Code);
      const preview=await requireStatus(await http('/api/pos/referrals/dynamic-preview',sameOrigin({
        clientId:referred,code,items:[{proId,sPrice:price,qty:1,bonus}],
      })),200,'dynamic POS preview through real HTTP');
      const {parseStagingVoucherPilotResponse}=await import('../../src/lib/referrals/dynamicPosPreviewContract');
      const quote=parseStagingVoucherPilotResponse(preview);
      check(quote && quote.programId===draft.programId.toLowerCase() && quote.friendDiscountBps===4000 &&
        quote.awardUnits===3000,'pilot quote bound to actual program 40/30 rather than legacy 50/20');
      const award={...salePayload(referred,'plain',code,undefined,40),dynamicReferralQuote:quote};
      check(Math.round(award.grandTotal*100)===quote.grandTotalMinor,'canonical quote and payment match');
      const rejected=await http('/api/sales',asJson('POST',{...award,dynamicReferralQuote:{...quote,awardUnits:1}},cookie));
      check(rejected.status===409 && await tenantClientSaleCount(referred)===0,'tampered award rejected without invoice');
      const awardInvoice=await postSale(award,'dynamic voucher source');
      const allocation=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
        .input('invoice',mssql.Int,awardInvoice).input('owner',mssql.Int,referrer).query(`
        SELECT a.ProgramId,a.RewardUnit,a.AwardUnits,v.VoucherID,v.Status,v.DiscountPercent
        FROM dbo.ReferralProgramAllocation a JOIN dbo.TblReferralDiscountVoucher v
          ON v.TenantId=a.TenantId AND v.AllocationClaimID=a.ClaimID AND v.ReferrerClientID=a.ReferrerClientID
        WHERE a.TenantId=@tenant AND a.InvoiceID=@invoice AND a.ReferrerClientID=@owner;`);
      const issued=allocation.recordset[0],voucherId=Number(issued?.VoucherID);
      check(allocation.recordset.length===1 && String(issued.ProgramId).toLowerCase()===draft.programId.toLowerCase() &&
        issued.RewardUnit==='VOUCHER_BPS' && Number(issued.AwardUnits)===3000 &&
        Number(issued.DiscountPercent)===30 && issued.Status==='ACTIVE' &&
        Number.isSafeInteger(voucherId) && voucherId>0,'exactly one program voucher persisted with allocation');
      const walletUrl='/api/pos/referrals/wallet?mode=unified-staging&clientId='+referrer;
      const wallet=await requireStatus(await http(walletUrl,{headers:{cookie}}),200,'unified staging wallet');
      const {parseUnifiedPosWallet}=await import('../../src/lib/referrals/posUnifiedWallet');
      const parsed=parseUnifiedPosWallet(wallet,referrer,false,true);
      check(parsed && parsed.creditCheckoutAvailable===creditSpendPilot && parsed.vouchers.length===1 &&
        parsed.vouchers[0].voucherId===voucherId && parsed.vouchers[0].source==='PROGRAM' &&
        parsed.vouchers[0].discountBps===3000 && parsed.vouchers[0].redemptionEnabled,
        'wallet displays only the issued redeemable program voucher');
      const spend={...salePayload(referrer,'plain',undefined,voucherId,30),
        dynamicReferralQuote:{kind:'VOUCHER_REDEMPTION',discountBps:3000}};
      const wrongOwner=await http('/api/sales',asJson('POST',{...spend,clientId:referredConcurrent},cookie));
      check(wrongOwner.status===409 && await tenantClientSaleCount(referredConcurrent)===0,'other client cannot spend voucher');
      const spendInvoice=await postSale(spend,'dynamic voucher redemption');
      const spent=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
        .input('voucher',mssql.BigInt,voucherId).query(`
        SELECT Status,UsedInvID FROM dbo.TblReferralDiscountVoucher WHERE TenantId=@tenant AND VoucherID=@voucher;`);
      check(spent.recordset.length===1 && spent.recordset[0].Status==='USED' &&
        Number(spent.recordset[0].UsedInvID)===spendInvoice,'voucher linked to exact paid redemption invoice');
      const second=await http('/api/sales',asJson('POST',{...spend,requestId:rememberRequestId()},cookie));
      check(second.status===409 && await tenantClientSaleCount(referrer)===2,'fresh UUID cannot spend voucher twice');
      const after=await requireStatus(await http(walletUrl,{headers:{cookie}}),200,'wallet after redemption');
      check(parseUnifiedPosWallet(after,referrer,false,true)?.vouchers.length===0,'spent voucher removed from available wallet');
      // Exercise the actual audited refund route, not a direct ledger update.
      // Source refunds preserve the earned reward; spend refunds restore the
      // exact original voucher and cannot generate a second allocation.
      await refund(awardInvoice,'dynamic voucher source');
      const sourceRefund=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
        .input('voucher',mssql.BigInt,voucherId).query(`
        SELECT c.Status AS ClaimStatus,v.Status AS VoucherStatus,v.UsedInvID,
               a.AwardUnits,a.InvoiceID
        FROM dbo.TblReferralDiscountVoucher v
        JOIN dbo.TblReferralVisitClaim c ON c.TenantId=v.TenantId AND c.ClaimID=v.ClaimID
        JOIN dbo.ReferralProgramAllocation a ON a.TenantId=v.TenantId AND a.ClaimID=v.AllocationClaimID
        WHERE v.TenantId=@tenant AND v.VoucherID=@voucher;`);
      const preserved=sourceRefund.recordset[0];
      check(sourceRefund.recordset.length===1 && preserved.ClaimStatus==='REVERSED' &&
        preserved.VoucherStatus==='USED' && Number(preserved.UsedInvID)===spendInvoice &&
        Number(preserved.AwardUnits)===3000 && Number(preserved.InvoiceID)===awardInvoice,
        'dynamic source refund preserves exact used voucher and immutable allocation');
      await refund(spendInvoice,'dynamic voucher redemption');
      const restored=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
        .input('voucher',mssql.BigInt,voucherId).query(`
        SELECT Status,UsedInvID,DiscountPercent FROM dbo.TblReferralDiscountVoucher
        WHERE TenantId=@tenant AND VoucherID=@voucher;`);
      check(restored.recordset.length===1 && restored.recordset[0].Status==='ACTIVE' &&
        restored.recordset[0].UsedInvID==null && Number(restored.recordset[0].DiscountPercent)===30,
        'dynamic redemption refund restores exact original 30% voucher');
      const restoredWallet=await requireStatus(await http(walletUrl,{headers:{cookie}}),200,'wallet after audited refund');
      const restoredParsed=parseUnifiedPosWallet(restoredWallet,referrer,false,true);
      check(restoredParsed?.vouchers.length===1 && restoredParsed.vouchers[0].voucherId===voucherId &&
        restoredParsed.vouchers[0].discountBps===3000 && restoredParsed.vouchers[0].redemptionEnabled,
        'restored voucher appears once in unified wallet');
      for(const payload of [award,spend]){
        const replayRefunded=await requireStatus(await http('/api/sales',asJson('POST',payload,cookie)),409,
          'refunded dynamic invoice UUID cannot create a second invoice');
        check(replayRefunded.code==='IDEMPOTENCY_INCONSISTENT','refunded dynamic UUID tombstone retained');
      }
      check(await tenantClientSaleCount(referred)===0 && await tenantClientSaleCount(referrer)===1,
        'refunded dynamic sales remain absent; only baseline owner sale remains');
      if(creditAwardPilot){
        const paused=await requireStatus(await http(admin+'/lifecycle',sameOrigin({
          programId:draft.programId,expectedRevision:1,programVersion:1,action:'PAUSE',
        })),201,'voucher program paused before credit award pilot');
        check(paused.phase==='PAUSED','voucher program inactive');
        const creditSaved=await requireStatus(await http(admin,sameOrigin({
          programId:null,expectedVersion:0,name:MARKER+'-CREDIT',
          rules:{priority:100,startsAtUtc:null,endsAtUtc:new Date(Date.now()+3600000).toISOString(),
            timeZone:'Africa/Cairo',inviteeAudience:'NEW',inactiveDays:90,referrerSegments:[],inviteeSegments:[],
            branchIds:[branchId],serviceIds:[proId],minimumInvoiceMinor:1,friendDiscountBps:3500,
            reward:{kind:'PER_REFERRAL',unit:'CREDIT_MINOR',amount:2500}},
        })),201,'credit award program saved through authenticated admin');
        const creditDraft=creditSaved.draft as {programId:string;version:number};
        check(creditDraft?.version===1&&typeof creditDraft.programId==='string','exact credit draft version returned');
        const creditLifecycle=await requireStatus(await http(admin+'/lifecycle',sameOrigin({
          programId:creditDraft.programId,expectedRevision:0,programVersion:1,action:'APPROVE',
        })),201,'credit program approved');
        check(creditLifecycle.phase==='IN_WINDOW','credit program in window');
        const creditPreview=await requireStatus(await http('/api/pos/referrals/dynamic-preview',sameOrigin({
          clientId:referredConcurrent,code,items:[{proId,sPrice:price,qty:1,bonus}],
        })),200,'credit award preview');
        const {parseStagingCreditAwardPilotResponse}=await import('../../src/lib/referrals/dynamicPosPreviewContract');
        const creditQuote=parseStagingCreditAwardPilotResponse(creditPreview);
        check(creditQuote&&creditQuote.programId===creditDraft.programId.toLowerCase()&&
          creditQuote.friendDiscountBps===3500&&creditQuote.unit==='CREDIT_MINOR'&&creditQuote.awardUnits===2500,
          'credit quote bound to exact campaign and 25 EGP award');
        const creditAward={...salePayload(referredConcurrent,'plain',code,undefined,35),dynamicReferralQuote:creditQuote};
        check(Math.round(creditAward.grandTotal*100)===creditQuote.grandTotalMinor,'credit award price and payment match');
        const creditInvoice=await postSale(creditAward,'dynamic credit award');
        const evidence=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
          .input('invoice',mssql.Int,creditInvoice).input('owner',mssql.Int,referrer).query(`
          SELECT a.ProgramId,a.RewardUnit,a.AwardUnits,c.Status,
            (SELECT COUNT(*) FROM dbo.TblReferralDiscountVoucher v WHERE v.TenantId=a.TenantId AND v.ClaimID=a.ClaimID) AS VoucherCount
          FROM dbo.ReferralProgramAllocation a JOIN dbo.TblReferralVisitClaim c
            ON c.TenantId=a.TenantId AND c.ClaimID=a.ClaimID
          WHERE a.TenantId=@tenant AND a.InvoiceID=@invoice AND a.ReferrerClientID=@owner;`);
        const ev=evidence.recordset[0];
        check(evidence.recordset.length===1&&String(ev.ProgramId).toLowerCase()===creditDraft.programId.toLowerCase()&&
          ev.RewardUnit==='CREDIT_MINOR'&&Number(ev.AwardUnits)===2500&&ev.Status==='APPLIED'&&Number(ev.VoucherCount)===0,
          'one immutable 25 EGP credit allocation, no duplicate voucher');
        const earned=await requireStatus(await http(walletUrl,{headers:{cookie}}),200,'wallet after credit award');
        const creditWallet=parseUnifiedPosWallet(earned,referrer,false,true);
        check(creditWallet.promoCreditMinor===2500&&creditWallet.creditCheckoutAvailable===creditSpendPilot&&
          Number(earned.creditEarnedMinor)===2500&&Number(earned.creditSpentMinor)===0,
          'wallet exposes exact earned credit and explicit spend admission');
        if(!creditSpendPilot){
          const deniedSpend=await requireStatus(await http('/api/sales',asJson('POST',{
            ...salePayload(referrer,'plain'),dynamicReferralQuote:{kind:'CREDIT_REDEMPTION',amountMinor:100},
          },cookie)),409,'credit spending not admitted by award-only pilot');
          check(deniedSpend.code==='REFERRAL_DISCOUNT_CONFLICT'&&await tenantClientSaleCount(referrer)===1,
            'award-only scope creates no credit redemption invoice');
        }else{
          const amountMinor=Math.min(2500,Math.round(price*100)-1);
          check(amountMinor>0,'catalog supports positive payable after credit');
          const priced=computeInvoiceItemsTotals([{sPrice:price,qty:1,bonus,discountPercent:0,discountValue:0}],{discountValue:amountMinor/100});
          const makeSpend=(clientId:number)=>{
            const base=salePayload(clientId,'plain');
            return {...base,items:[{...base.items[0],sPriceAfterDis:priced.grandTotal}],
              grandTotal:priced.grandTotal,subTotal:priced.subTotal,totalBonus:priced.totalBonus,
              paymentAllocations:[{paymentMethodId:method,amount:priced.grandTotal}],payCash:priced.grandTotal,
              dynamicReferralQuote:{kind:'CREDIT_REDEMPTION',amountMinor}};
          };
          const wrong=await http('/api/sales',asJson('POST',makeSpend(referred),cookie));
          check(wrong.status===409&&await tenantClientSaleCount(referred)===0,'other client cannot spend credit');
          const spend=makeSpend(referrer);
          const spendInvoice=await postSale(spend,'dynamic credit redemption');
          const balanceAfter=await requireStatus(await http(walletUrl,{headers:{cookie}}),200,'wallet after credit redemption');
          check(parseUnifiedPosWallet(balanceAfter,referrer,false,true).promoCreditMinor===2500-amountMinor&&
            Number(balanceAfter.creditSpentMinor)===amountMinor,'exact credit debit and no duplicate on UUID replay');
          const overspend=await http('/api/sales',asJson('POST',{
            ...makeSpend(referrer),dynamicReferralQuote:{kind:'CREDIT_REDEMPTION',amountMinor:2501},
          },cookie));
          check(overspend.status===409&&await tenantClientSaleCount(referrer)===2,'fresh UUID cannot overdraw credit');
          await refund(spendInvoice,'dynamic credit redemption');
          const balanceRestored=await requireStatus(await http(walletUrl,{headers:{cookie}}),200,'wallet after credit refund');
          check(parseUnifiedPosWallet(balanceRestored,referrer,false,true).promoCreditMinor===2500&&
            Number(balanceRestored.creditSpentMinor)===0,'exact credit restored once');
          const persisted=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
            .input('invoice',mssql.Int,spendInvoice).input('owner',mssql.Int,referrer).query(`
            SELECT s.AmountMinor,s.ClientID,r.ActorUserID
            FROM dbo.ReferralProgramCreditSpend s JOIN dbo.ReferralProgramCreditRestoration r
              ON r.TenantId=s.TenantId AND r.InvoiceID=s.InvoiceID
            WHERE s.TenantId=@tenant AND s.InvoiceID=@invoice AND s.ClientID=@owner;`);
          check(persisted.recordset.length===1&&Number(persisted.recordset[0].AmountMinor)===amountMinor&&
            Number(persisted.recordset[0].ActorUserID)>0,'one original debit and one audited restoration');
          const replay=await requireStatus(await http('/api/sales',asJson('POST',spend,cookie)),409,'refunded credit sale UUID tombstone');
          check(replay.code==='IDEMPOTENCY_INCONSISTENT'&&await tenantClientSaleCount(referrer)===1,'refunded credit sale cannot replay');
          console.log('CUT248_DYNAMIC_CREDIT_SPEND_REFUND_HTTP_STAGING_PASS');
        }
        // Do not exercise unapproved source-refund policy. The existing exact
        // synthetic-tenant cleanup removes this paid fixture after server shutdown.
        console.log('CUT248_DYNAMIC_CREDIT_AWARD_HTTP_STAGING_PASS');
        if(coinAwardPilot){
          check(Number.isSafeInteger(referredCoins)&&referredCoins>0,'dedicated synthetic coins invitee');
          const coinPaused=await requireStatus(await http(admin+'/lifecycle',sameOrigin({
            programId:creditDraft.programId,expectedRevision:1,programVersion:1,action:'PAUSE',
          })),201,'credit campaign paused before coin pilot');
          check(coinPaused.phase==='PAUSED','credit campaign inactive');
          // Use the existing loyalty schema, as in the rollback SQL fixture.
          // The synthetic owner may not yet have a wallet; initialize at zero
          // only after proving this exact run's identity and exclusive ownership.
          // No points are granted by fixture setup.
          const walletSetup=new mssql.Transaction(pool);
          await walletSetup.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
          try {
            const seed=await walletSetup.request()
              .input('tenant',mssql.UniqueIdentifier,testTenantId)
              .input('owner',mssql.Int,referrer)
              .input('branch',mssql.Int,branchId)
              .input('marker',mssql.NVarChar(100),MARKER)
              .input('code',mssql.NVarChar(64),tenantCode)
              .query(`
              IF DB_NAME()<>N'last132_agent' OR SUSER_SNAME()<>N'drvo_agent'
                OR XACT_STATE()<>1 OR @@TRANCOUNT<>1
                THROW 51000,'Unexpected coin fixture SQL identity',1;
              IF NOT EXISTS(SELECT 1 FROM dbo.Tenant WITH(UPDLOCK,HOLDLOCK)
                WHERE TenantId=@tenant AND Code=@code AND Name=@marker
                AND Code<>N'CASHER_BOOT')
                THROW 51000,'Unexpected coin fixture tenant',1;
              IF NOT EXISTS(SELECT 1 FROM dbo.Location WITH(HOLDLOCK)
                WHERE TenantId=@tenant AND LegacyBranchId=@branch AND Status=N'active')
                OR EXISTS(SELECT 1 FROM dbo.Location WITH(HOLDLOCK)
                WHERE TenantId<>@tenant AND LegacyBranchId=@branch)
                THROW 51000,'Unexpected coin fixture branch',1;
              IF NOT EXISTS(SELECT 1 FROM dbo.TblClient WITH(UPDLOCK,HOLDLOCK)
                WHERE TenantId=@tenant AND ClientID=@owner
                  AND Name=@marker+N'-REFERRER' AND Notes=N'CUT248-HTTP-SYNTHETIC')
                THROW 51000,'Unexpected coin fixture owner',1;
              IF NOT EXISTS(SELECT 1 FROM dbo.TblClientLoyalty WITH(UPDLOCK,HOLDLOCK)
                WHERE ClientID=@owner)
              BEGIN
                DECLARE @tier INT=(SELECT TOP(1) TierID FROM dbo.TblLoyaltyTier
                  WHERE IsActive=1 ORDER BY MinLifetimePoints,TierID);
                IF @tier IS NULL THROW 51000,'No active loyalty tier for staging fixture',1;
                INSERT dbo.TblClientLoyalty(ClientID,TierID,PointsBalance,LifetimeEarnedPoints,IsActive)
                  VALUES(@owner,@tier,0,0,1);
              END;
              SELECT ClientLoyaltyID FROM dbo.TblClientLoyalty WITH(HOLDLOCK)
                WHERE ClientID=@owner AND IsActive=1;`);
            const walletId=Number(seed.recordset[0]?.ClientLoyaltyID);
            check(seed.recordset.length===1&&Number.isSafeInteger(walletId)&&walletId>0&&walletId<=2147483647,
              'exactly one existing-schema synthetic wallet available');
            smokeLoyaltyIds.add(walletId);
            await walletSetup.commit();
          } catch(error) {
            try { await walletSetup.rollback(); }
            catch(rollbackError) { throw new AggregateError([error,rollbackError],'Synthetic wallet setup rollback not confirmed'); }
            throw error;
          }
          const beforeCoins=await requireStatus(await http(walletUrl,{headers:{cookie}}),200,'wallet before coins');
          const baseline=parseUnifiedPosWallet(beforeCoins,referrer,false,true);
          check(baseline&&baseline.coins!==null,'synthetic referrer has initialized loyalty wallet');
          const coinSaved=await requireStatus(await http(admin,sameOrigin({
            programId:null,expectedVersion:0,name:MARKER+'-COINS',
            rules:{priority:100,startsAtUtc:null,endsAtUtc:new Date(Date.now()+3600000).toISOString(),
              timeZone:'Africa/Cairo',inviteeAudience:'NEW',inactiveDays:90,referrerSegments:[],inviteeSegments:[],
              branchIds:[branchId],serviceIds:[proId],minimumInvoiceMinor:1,friendDiscountBps:3000,
              reward:{kind:'PER_REFERRAL',unit:'COINS',amount:20}},
          })),201,'coin award program saved through authenticated admin');
          const coinDraft=coinSaved.draft as {programId:string;version:number};
          check(coinDraft?.version===1&&typeof coinDraft.programId==='string','exact coin draft version');
          const coinLifecycle=await requireStatus(await http(admin+'/lifecycle',sameOrigin({
            programId:coinDraft.programId,expectedRevision:0,programVersion:1,action:'APPROVE',
          })),201,'coin campaign approved');
          check(coinLifecycle.phase==='IN_WINDOW','coin campaign in window');
          const coinPreview=await requireStatus(await http('/api/pos/referrals/dynamic-preview',sameOrigin({
            clientId:referredCoins,code,items:[{proId,sPrice:price,qty:1,bonus}],
          })),200,'coin award preview');
          const {parseStagingCoinAwardPilotResponse}=await import('../../src/lib/referrals/dynamicPosPreviewContract');
          const coinQuote=parseStagingCoinAwardPilotResponse(coinPreview);
          check(coinQuote&&coinQuote.programId===coinDraft.programId.toLowerCase()&&
            coinQuote.friendDiscountBps===3000&&coinQuote.unit==='COINS'&&coinQuote.awardUnits===20,
            'coin quote bound to exact program and amount');
          const coinAward={...salePayload(referredCoins,'plain',code,undefined,30),dynamicReferralQuote:coinQuote};
          check(Math.round(coinAward.grandTotal*100)===coinQuote.grandTotalMinor,'coin award price matches payment');
          const coinInvoice=await postSale(coinAward,'dynamic coin award');
          const posted=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
            .input('invoice',mssql.Int,coinInvoice).input('owner',mssql.Int,referrer).query(`
            SELECT a.AwardUnits,l.PointsDelta,l.PointsBefore,l.PointsAfter,l.SourceInvID,l.SourceInvType
            FROM dbo.ReferralProgramAllocation a JOIN dbo.TblLoyaltyPointLedger l
              ON l.IdempotencyKey=CONCAT(N'REFERRAL-ALLOC-',LOWER(CONVERT(nvarchar(36),a.TenantId)),N'-',a.ClaimID)
            JOIN dbo.TblClient c ON c.TenantId=a.TenantId AND c.ClientID=l.ClientID
            WHERE a.TenantId=@tenant AND a.InvoiceID=@invoice AND a.ReferrerClientID=@owner AND l.ClientID=@owner
              AND a.RewardUnit=N'COINS' AND l.MovementType=N'REFERRAL_BONUS';`);
          const movement=posted.recordset[0];
          check(posted.recordset.length===1&&Number(movement.AwardUnits)===20&&Number(movement.PointsDelta)===20&&
            Number(movement.SourceInvID)===coinInvoice&&movement.SourceInvType==='مبيعات'&&
            Math.round(Number(movement.PointsBefore)*100)===Math.round(baseline.coins*100)&&
            Math.round(Number(movement.PointsAfter)*100)===Math.round(baseline.coins*100)+2000,
            'one immutable coin allocation and one exact loyalty ledger movement');
          const afterCoins=await requireStatus(await http(walletUrl,{headers:{cookie}}),200,'wallet after coin award');
          const current=parseUnifiedPosWallet(afterCoins,referrer,false,true);
          check(current&&current.coins!==null&&Math.round(current.coins*100)===Math.round(baseline.coins*100)+2000&&
            current.promoCreditMinor===baseline.promoCreditMinor&&current.vouchers.length===baseline.vouchers.length,
            'coin award only affects existing coin balance, never credit or voucher');
          console.log('CUT248_DYNAMIC_COIN_AWARD_HTTP_STAGING_PASS');
          // Approved source-refund policy: unspent referral coins are taken back
          // through the audited refund route, once, never below zero.
          await refund(coinInvoice,'dynamic coin award source');
          const taken=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
            .input('invoice',mssql.Int,coinInvoice).input('owner',mssql.Int,referrer).query(`
            SELECT l.PointsDelta,l.PointsBefore,l.PointsAfter,c.Status
            FROM dbo.ReferralProgramAllocation a
            JOIN dbo.TblReferralVisitClaim c ON c.TenantId=a.TenantId AND c.ClaimID=a.ClaimID
            JOIN dbo.TblLoyaltyPointLedger l
              ON l.IdempotencyKey=CONCAT(N'REFERRAL-REV-ALLOC-',LOWER(CONVERT(nvarchar(36),a.TenantId)),N'-',a.ClaimID)
            WHERE a.TenantId=@tenant AND a.InvoiceID=@invoice AND a.ReferrerClientID=@owner AND l.ClientID=@owner
              AND l.MovementType=N'REFERRAL_BONUS_REVERSAL';`);
          const back=taken.recordset[0];
          check(taken.recordset.length===1&&Number(back.PointsDelta)===-20&&back.Status==='REVERSED'&&
            Math.round(Number(back.PointsAfter)*100)===Math.round(baseline.coins*100),
            'source refund takes back the exact unspent referral coins once');
          const afterRefund=parseUnifiedPosWallet(await requireStatus(await http(walletUrl,{headers:{cookie}}),200,'wallet after coin source refund'),referrer,false,true);
          check(afterRefund&&afterRefund.coins!==null&&Math.round(afterRefund.coins*100)===Math.round(baseline.coins*100),
            'coin balance back to its value before the award');
          console.log('CUT248_DYNAMIC_COIN_SOURCE_REFUND_HTTP_STAGING_PASS');
        }
      }
      await refund(ownerInvoice,'dynamic referrer baseline');
      console.log('CUT248_DYNAMIC_VOUCHER_HTTP_STAGING_PASS');
      return;
    }

    // Two independently dispatched authenticated requests with the SAME UUID
    // must serialize in the real POST handler. This does not simulate different
    // cashier identities: both requests deliberately use the same staff actor.
    const race=salePayload(referrer,'plain');
    const beforeRace=await tenantClientSaleCount(referrer);
    const raceOutcomes=await concurrentSales('same UUID',[race,race]);
    const statuses=raceOutcomes.map(o=>o.status).sort((a,b)=>a-b);
    check(statuses.length===2 && statuses[0]===200 && statuses[1]===201,
      'same UUID concurrent HTTP posts have one sale and one replay');
    const racedInvoice=Number(raceOutcomes[0].data.invID);
    check(Number.isSafeInteger(racedInvoice) && racedInvoice>0 &&
      Number(raceOutcomes[1].data.invID)===racedInvoice &&
      raceOutcomes.some(o=>o.status===200 && o.data.replayed===true),
      'parallel HTTP retries return exactly the original paid invoice identity');
    smokeIds.push(racedInvoice);
    const afterRace=await tenantClientSaleCount(referrer);
    check(afterRace===beforeRace+1,
      'two concurrent HTTP saves produce only one tenant-owned sale header');
    const raceEffects=await invoiceEffects(racedInvoice);
    check(Number(raceEffects.InvoiceHeads)===1 &&
      Number(raceEffects.RequestRows)===1 &&
      Number(raceEffects.PaymentRows)>=1 &&
      money(Number(raceEffects.PaymentValue))===money(race.grandTotal),
      'concurrent HTTP sale has one UUID record and exactly one paid total');


    const sourceCodeR=await pool.request()
      .input('tenant',mssql.UniqueIdentifier,testTenantId)
      .input('client',mssql.Int,referrer)
      .query(`SELECT Code FROM dbo.TblReferralCustomerCode
        WHERE TenantId=@tenant AND ReferrerClientID=@client
          AND ActivatedAtUtc IS NOT NULL;`);
    check(sourceCodeR.recordset.length===1,'paid referrer owns permanent active code');
    const code=String(sourceCodeR.recordset[0].Code);

    // Authenticated real HTTP boundary: two benefit types cannot be combined.
    // This request uses only the synthetic tenant and an intentionally invalid
    // voucher code. No staging reward schema or reward write flag is enabled.
    const beforeStacking=await tenantClientSaleCount(referred);
    const stacked={...salePayload(referred,'first',code),cutClubVoucherCode:'CUT-'+'0'.repeat(40)};
    await requireStatus(await http('/api/sales',asJson('POST',stacked,cookie)),409,'reward voucher and referral cannot be combined');
    check(await tenantClientSaleCount(referred)===beforeStacking,'rejected stacked request creates no invoice');
    const rejectedRequest=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
      .input('request',mssql.UniqueIdentifier,stacked.requestId).query(`
        SELECT COUNT(*) AS Cnt FROM dbo.TblPosSaleRequest WHERE TenantId=@tenant AND RequestID=@request
      `);
    check(Number(rejectedRequest.recordset[0].Cnt)===0,'rejected stacked request reserves no durable sale key');
    const preview=await requireStatus(
      await http('/api/pos/referrals/preview?code='+encodeURIComponent(code)+
        '&referredClientId='+referred,{headers:{cookie}}),
      200,'authenticated first visit preview');
    check(preview.eligible===true && Number(preview.discountPercent)===50,
      '50% offer eligibility sourced from SQL');

    const foreignMethod = salePayload(referred,'first',code);
    foreignMethod.paymentMethodId = 2147483640;
    foreignMethod.paymentAllocations = [{
      paymentMethodId: 2147483640, amount: foreignMethod.grandTotal,
    }];
    const rejectedMethod = await requireStatus(
      await http('/api/sales',asJson('POST',foreignMethod,cookie)),404,
      'referral must reject unowned payment method');
    check(rejectedMethod.code==='REFERRAL_NOT_ELIGIBLE',
      'staff tenant must own payment method on referral checkout');


    // Different UUIDs competing for one FIRST visit are NOT retries.
    // Only one paid 50% invoice and one earned voucher may exist.
    // The loser must roll back its invoice, request key and discount claim.
    const competingA=salePayload(referredConcurrent,'first',code);
    const competingB=salePayload(referredConcurrent,'first',code);
    const beforeFirstRace=await tenantClientSaleCount(referredConcurrent);
    const firstOutcomes=await concurrentSales('distinct UUID first visit',[competingA,competingB]);
    const winnerIndices=firstOutcomes
      .map((o,index)=>o.status===201?index:-1).filter(index=>index>=0);
    const loserIndices=firstOutcomes
      .map((o,index)=>o.status===409?index:-1).filter(index=>index>=0);
    check(winnerIndices.length===1 && loserIndices.length===1,
      'two distinct UUIDs racing for first-visit 50% create one sale and reject the other');
    const winnerIndex=winnerIndices[0], loserIndex=loserIndices[0];
    const wonRequest=[competingA,competingB][winnerIndex];
    const lostRequest=[competingA,competingB][loserIndex];
    const raceReferralInvoice=Number(firstOutcomes[winnerIndex].data.invID);
    check(Number.isSafeInteger(raceReferralInvoice) && raceReferralInvoice>0,
      'winning first-visit race persisted one valid paid invoice');
    smokeIds.push(raceReferralInvoice);
    const afterFirstRace=await tenantClientSaleCount(referredConcurrent);
    check(afterFirstRace===beforeFirstRace+1,
      'losing distinct-UUID referral race did not create a second invoice');
    const loss=await pool.request()
      .input('tenant',mssql.UniqueIdentifier,testTenantId)
      .input('requestId',mssql.UniqueIdentifier,lostRequest.requestId)
      .query('SELECT COUNT(*) AS cnt FROM dbo.TblPosSaleRequest WHERE TenantId=@tenant AND RequestID=@requestId;');
    check(Number(loss.recordset[0].cnt)===0,
      'losing first-visit referral UUID was rolled back without request tombstone');
    const firstRaceClaim=await pool.request()
      .input('tenant',mssql.UniqueIdentifier,testTenantId)
      .input('client',mssql.Int,referredConcurrent)
      .query(`SELECT COUNT(*) AS Claims, COUNT(DISTINCT v.VoucherID) AS Vouchers
        FROM dbo.TblReferralVisitClaim c
        LEFT JOIN dbo.TblReferralDiscountVoucher v
          ON v.TenantId=c.TenantId AND v.ClaimID=c.ClaimID
        WHERE c.TenantId=@tenant AND c.ReferredClientID=@client
          AND c.Status=N'APPLIED';`);
    check(Number(firstRaceClaim.recordset[0].Claims)===1 &&
      Number(firstRaceClaim.recordset[0].Vouchers)===1,
      'one referral claim and one reward voucher survive competing different UUIDs');
    const wonReplay=await requireStatus(
      await http('/api/sales',asJson('POST',wonRequest,cookie)),200,
      'winning first-visit UUID replay after competing purchase');
    check(Number(wonReplay.invID)===raceReferralInvoice && wonReplay.replayed===true,
      'winning first-visit request replay returns identical invoice without duplicate discount');

    const first=salePayload(referred,'first',code);
    const firstInvoice=await postSale(first,'50% referred first visit');
    const claim=await pool.request()
      .input('tenant',mssql.UniqueIdentifier,testTenantId)
      .input('client',mssql.Int,referred)
      .query(`SELECT c.Status AS ClaimStatus,c.FirstPaidInvID,
        v.VoucherID,v.Status AS VoucherStatus FROM dbo.TblReferralVisitClaim c
        JOIN dbo.TblReferralDiscountVoucher v ON v.TenantId=c.TenantId
           AND v.ClaimID=c.ClaimID
        WHERE c.TenantId=@tenant AND c.ReferredClientID=@client;`);
    check(claim.recordset.length===1 &&
      claim.recordset[0].ClaimStatus==='APPLIED' &&
      Number(claim.recordset[0].FirstPaidInvID)===firstInvoice &&
      claim.recordset[0].VoucherStatus==='ACTIVE',
      'one claim and one 20% voucher persisted for 50% purchase');
    const voucherId=Number(claim.recordset[0].VoucherID);
    const wallet=await requireStatus(
      await http('/api/pos/referrals/wallet?clientId='+referrer,{headers:{cookie}}),
      200,'authenticated earned wallet');
    check(Array.isArray(wallet.vouchers) &&
      wallet.vouchers.some((v:Record<string,unknown>)=>Number(v.voucherId)===voucherId),
      'wallet actually exposes earned voucher');

    const reward=salePayload(referrer,'reward',undefined,voucherId);
    const rewardInvoice=await postSale(reward,'20% subsequent voucher redemption');
    const spent=await pool.request()
      .input('tenant',mssql.UniqueIdentifier,testTenantId)
      .input('voucherId',mssql.BigInt,voucherId)
      .query(`SELECT Status,UsedInvID FROM dbo.TblReferralDiscountVoucher
        WHERE TenantId=@tenant AND VoucherID=@voucherId;`);
    check(spent.recordset[0]?.Status==='USED' &&
      Number(spent.recordset[0]?.UsedInvID)===rewardInvoice,
      'same 20% voucher marked USED by paid HTTP invoice');
    const foreign=await http('/api/pos/referrals/wallet?clientId=2147483640',
      {headers:{cookie}});
    check(foreign.status===404,'unowned customer ID is never exposed');

    await refund(firstInvoice,'referred source');
    const preserved=await pool.request()
      .input('tenant',mssql.UniqueIdentifier,testTenantId)
      .input('voucherId',mssql.BigInt,voucherId)
      .query(`SELECT c.Status AS ClaimStatus,v.Status AS VoucherStatus
        FROM dbo.TblReferralDiscountVoucher v
        JOIN dbo.TblReferralVisitClaim c ON c.ClaimID=v.ClaimID
        WHERE v.TenantId=@tenant AND v.VoucherID=@voucherId;`);
    check(preserved.recordset[0]?.ClaimStatus==='REVERSED' &&
      preserved.recordset[0]?.VoucherStatus==='USED',
      'source refund keeps already-earned voucher per commercial policy');
    await refund(rewardInvoice,'voucher redemption');
    const restored=await pool.request()
      .input('tenant',mssql.UniqueIdentifier,testTenantId)
      .input('voucherId',mssql.BigInt,voucherId)
      .query(`SELECT Status,UsedInvID FROM dbo.TblReferralDiscountVoucher
        WHERE TenantId=@tenant AND VoucherID=@voucherId;`);
    check(restored.recordset[0]?.Status==='ACTIVE' &&
      restored.recordset[0]?.UsedInvID==null,
      'audited refund restores original voucher without new award');

    const afterRefund=await requireStatus(
      await http('/api/sales',asJson('POST',first,cookie)),409,
      'refunded invoice UUID tombstone still rejects replay');
    check(afterRefund.code==='IDEMPOTENCY_INCONSISTENT',
      'no double charge even after original paid invoice deleted');
    await refund(raceReferralInvoice,'competing different-UUID 50% referral winner');
    await refund(racedInvoice,'concurrent same-UUID plain sale');
    await refund(ownerInvoice,'referrer baseline');
    console.log('CUT248_REFERRAL_AUTHENTICATED_HTTP_STAGING_PASS');
  } finally {
    try{
    if(app?.pid){
      // Terminate only the process group created by this detached child, not other CI or host processes.
      const pid=app.pid;
      try{process.kill(-pid,'SIGTERM');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}
      await new Promise(resolve=>setTimeout(resolve,1000));
      try{process.kill(-pid,'SIGKILL');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}
    }
    if(tenantCode){
      await assertIdentity(pool);
      const owned=await pool.request().input('code',mssql.NVarChar(64),tenantCode)
        .query('SELECT TenantId,Name FROM dbo.Tenant WHERE Code=@code');
      if(owned.recordset.length){
        check(owned.recordset.length===1 && owned.recordset[0].Name===MARKER &&
          (!testTenantId || String(owned.recordset[0].TenantId).toLowerCase()===testTenantId.toLowerCase()),
          'cleanup scoped to this run exact newly provisioned synthetic tenant');
        if(branchId>0){
          // Capture exact persisted identities even if a concurrent request
          // committed but the HTTP response or assertion did not succeed.
          const ownedInvoices=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
            .input('branch',mssql.Int,branchId).query(`
              SELECT h.invID FROM dbo.TblinvServHead h
              WHERE h.BranchID=@branch AND h.invType=N'مبيعات'
                AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=h.BranchID AND l.TenantId=@tenant)
                AND NOT EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=h.BranchID AND l.TenantId<>@tenant)
              UNION
              SELECT r.InvID FROM dbo.TblPosSaleRequest r
              WHERE r.TenantId=@tenant AND r.BranchID=@branch AND r.InvID IS NOT NULL;`);
          for(const row of ownedInvoices.recordset){
            const id=Number(row.invID);
            check(Number.isSafeInteger(id)&&id>0,'valid synthetic persisted invoice identity');
            if(!smokeIds.includes(id))smokeIds.push(id);
          }
          const ownedKeys=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId)
            .query('SELECT CONVERT(varchar(36),RequestID) AS RequestID FROM dbo.TblPosSaleRequest WHERE TenantId=@tenant;');
          for(const row of ownedKeys.recordset){
            const key=String(row.RequestID).toLowerCase();
            check(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(key),'valid synthetic persisted request identity');
            smokeRequestIds.add(key);
          }
          // Capture every remaining branch cash row, including non-sale
          // reversal/transfer rows, before deleting the ownership mapping.
          const captured=await pool.request().input('branch',mssql.Int,branchId)
            .input('tenant',mssql.UniqueIdentifier,testTenantId)
            .query(`SELECT CONVERT(varchar(24),m.ID) AS CashID
              FROM dbo.TblCashMove m WHERE m.BranchID=@branch
              AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=m.BranchID AND l.TenantId=@tenant)
              AND NOT EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=m.BranchID AND l.TenantId<>@tenant);`);
          for(const row of captured.recordset){
            const id=String(row.CashID);
            check(/^[1-9][0-9]{0,18}$/.test(id),'valid final synthetic cash identity');
            smokeCashIds.add(id);
          }
        }
        // Capture loyalty row identities while tenant ownership is still available.
        // No lookup based solely on an invoice number, which can be reused.
        if(coinAwardPilot&&testTenantId){
          const loyalty=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId).query(`
            SELECT w.ClientLoyaltyID FROM dbo.TblClientLoyalty w
            JOIN dbo.TblClient c ON c.ClientID=w.ClientID
            WHERE c.TenantId=@tenant;
            SELECT l.LedgerID FROM dbo.TblLoyaltyPointLedger l
            JOIN dbo.TblClient c ON c.ClientID=l.ClientID
            WHERE c.TenantId=@tenant;`);
          check(loyalty.recordsets.length===2,'exact synthetic loyalty cleanup scope');
          for(const row of (loyalty.recordsets as mssql.IRecordSet<any>[])[0]){
            const id=Number(row.ClientLoyaltyID);
            check(Number.isSafeInteger(id)&&id>0&&id<=2147483647,'valid synthetic wallet identity');
            smokeLoyaltyIds.add(id);
          }
          for(const row of (loyalty.recordsets as mssql.IRecordSet<any>[])[1]){
            const id=Number(row.LedgerID);
            check(Number.isSafeInteger(id)&&id>0,'valid synthetic loyalty movement identity');
            smokeLoyaltyLedgerIds.add(id);
          }
          check(smokeLoyaltyIds.size+smokeLoyaltyLedgerIds.size<=1000,'bounded loyalty cleanup proof');
        }
        console.log('CUT248_CLEANUP_SCOPE',JSON.stringify({marker:MARKER,branchId,invoiceIds:smokeIds,cashRowCount:smokeCashIds.size,uuidCount:smokeRequestIds.size}));
        const {purgeSmokeTenant}=await import('./smokeTenantPurge');
        await purgeSmokeTenant(pool,tenantCode);
      }
      const left=await pool.request()
        .input('code',mssql.NVarChar(64),tenantCode)
        .query('SELECT COUNT(*) AS cnt FROM dbo.Tenant WHERE Code=@code');
      check(Number(left.recordset[0]?.cnt)===0,'disposable tenant purged');
      if(voucherPilot && testTenantId){
        const residue=await pool.request().input('tenant',mssql.UniqueIdentifier,testTenantId).query(`SELECT
          (SELECT COUNT(*) FROM dbo.ReferralProgramDraftVersion WHERE TenantId=@tenant) AS Drafts,
          (SELECT COUNT(*) FROM dbo.ReferralProgramLifecycleEvent WHERE TenantId=@tenant) AS Events,
          (SELECT COUNT(*) FROM dbo.ReferralProgramAllocation WHERE TenantId=@tenant) AS Allocations,
          (SELECT COUNT(*) FROM dbo.TblReferralVisitClaim WHERE TenantId=@tenant) AS Claims,
          (SELECT COUNT(*) FROM dbo.TblReferralDiscountVoucher WHERE TenantId=@tenant) AS Vouchers,
          (SELECT COUNT(*) FROM dbo.ReferralProgramCreditSpend WHERE TenantId=@tenant) AS CreditSpends,
          (SELECT COUNT(*) FROM dbo.ReferralProgramCreditRestoration WHERE TenantId=@tenant) AS CreditRestorations;`);
        check(residue.recordset.length===1 && Object.values(residue.recordset[0]).every(n=>Number(n)===0),
          'dynamic pilot drafts, lifecycle, allocations, claims and vouchers cleaned');
      }
      if(coinAwardPilot&&testTenantId){
        const req=pool.request().input('prefix',mssql.NVarChar(100),'REFERRAL-ALLOC-'+testTenantId.toLowerCase()+'-');
        const wallets=[...smokeLoyaltyIds],movements=[...smokeLoyaltyLedgerIds];
        wallets.forEach((id,i)=>req.input('wallet'+i,mssql.Int,id));
        movements.forEach((id,i)=>req.input('movement'+i,mssql.BigInt,id));
        const r=await req.query(`
          SELECT
            (SELECT COUNT(*) FROM dbo.TblClientLoyalty
              WHERE ${wallets.length?'ClientLoyaltyID IN ('+wallets.map((_,i)=>'@wallet'+i).join(',')+')':'1=0'}) AS Wallets,
            (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger
              WHERE LEFT(IdempotencyKey,LEN(@prefix))=@prefix
              ${wallets.length?'OR ClientLoyaltyID IN ('+wallets.map((_,i)=>'@wallet'+i).join(',')+')':''}
              ${movements.length?'OR LedgerID IN ('+movements.map((_,i)=>'@movement'+i).join(',')+')':''}) AS Movements;`);
        check(r.recordset.length===1&&Object.values(r.recordset[0]).every(n=>Number(n)===0),
          'exact synthetic coin wallet and ledger cleanup proved');
      }
      // A global invID-only lookup is not a stable cleanup identity: the
      // synthetic tenant's request tombstones were just purged and another
      // staging workflow can allocate that number. First prove *our* exact
      // financial rows are gone; then classify any remaining numeric match.
      // Never delete, ignore, or classify an ambiguously owned row as foreign.
      if(branchId>0){
        const req=pool.request().input('branch',mssql.Int,branchId)
          .input('marker',mssql.NVarChar(100),MARKER);
        const cashIds=[...smokeCashIds];
        check(cashIds.length<=1000,'bounded synthetic cash cleanup proof');
        cashIds.forEach((id,i)=>req.input('cash'+i,mssql.BigInt,id));
        const scoped=await req.query(`
          SELECT
            (SELECT COUNT(*) FROM dbo.TblinvServHead
              WHERE BranchID=@branch OR Notes=@marker OR Notes2=@marker) AS Heads,
            (SELECT COUNT(*) FROM dbo.TblCashMove
              WHERE BranchID=@branch OR Notes=@marker
              ${cashIds.length?'OR ID IN ('+cashIds.map((_,i)=>'@cash'+i).join(',')+')':''}) AS Cash;`);
        const counts=scoped.recordset[0];
        console.log('CUT248_EXACT_FINANCIAL_RESIDUE',JSON.stringify(counts));
        check(Number(counts.Heads)===0&&Number(counts.Cash)===0,
          'exact synthetic branch, marker and cash identity cleanup proved');
      }
      for(const id of smokeIds){
        const remaining=await pool.request().input('id',mssql.Int,id)
          .input('branch',mssql.Int,branchId)
          .input('tenant',mssql.UniqueIdentifier,testTenantId)
          .input('marker',mssql.NVarChar(100),MARKER)
          .query(`WITH matches AS (
            SELECT N'head' AS Kind,h.BranchID,
              CASE WHEN h.Notes=@marker OR h.Notes2=@marker THEN 1 ELSE 0 END AS MarkerMatch
            FROM dbo.TblinvServHead h WHERE h.invID=@id AND h.invType=N'مبيعات'
            UNION ALL
            SELECT N'cash',m.BranchID,CASE WHEN m.Notes=@marker THEN 1 ELSE 0 END
            FROM dbo.TblCashMove m WHERE m.invID=@id AND m.invType=N'مبيعات'
          ), classified AS (
            SELECT CASE WHEN m.MarkerMatch=0 AND m.BranchID IS NOT NULL AND m.BranchID<>@branch
              AND (SELECT COUNT(DISTINCT l.TenantId) FROM dbo.Location l
                INNER JOIN dbo.Tenant t ON t.TenantId=l.TenantId
                WHERE l.LegacyBranchId=m.BranchID)=1
              AND NOT EXISTS(SELECT 1 FROM dbo.Location l
                WHERE l.LegacyBranchId=m.BranchID AND l.TenantId=@tenant)
              THEN 1 ELSE 0 END AS ProvenForeign FROM matches m
          )
          SELECT COUNT(*) AS Matches,
            ISNULL(SUM(ProvenForeign),0) AS ForeignRows,
            ISNULL(SUM(1-ProvenForeign),0) AS UnresolvedRows FROM classified;`);
        const row=remaining.recordset[0];
        console.log('CUT248_INVOICE_CLEANUP_CLASSIFICATION',JSON.stringify({id,...row}));
        check(Number(row.UnresolvedRows)===0,
          'no synthetic or ambiguously owned financial row remains for invoice '+id);
      }
      for(const requestId of smokeRequestIds){
        const x=await pool.request()
          .input('id',mssql.UniqueIdentifier,requestId)
          .query('SELECT COUNT(*) AS cnt FROM dbo.TblPosSaleRequest WHERE RequestID=@id');
        check(Number(x.recordset[0].cnt)===0,'synthetic UUID ledger cleanup proved');
      }
    }
    }finally{
      await pool.close();
      try{const {closePool}=await import('../../src/lib/db');await closePool();}
      catch{/* shared pool may already be closed by the test */}
    }
  }
}
void main().then(()=>{console.log('CUT248_HTTP_SMOKE_EXIT_OK');process.exit(0);})
  .catch(e=>{console.error('CUT248_HTTP_SMOKE_EXIT_FAILED:',
    e instanceof Error?e.message:String(e));process.exit(1);});
