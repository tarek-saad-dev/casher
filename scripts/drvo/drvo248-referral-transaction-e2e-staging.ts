#!/usr/bin/env npx tsx
/**
 * CUT Referral 50/20 real-SQL transactional staging proof (#248).
 * Executes BOTH actual POS transactional writer cores, claim/voucher logic,
 * payment/treasury/inventory assertions and refund transition logic inside
 * ONE SERIALIZABLE SQL transaction. Unconditionally ROLLBACK: no persistent
 * invoice, client, voucher, cash movement or request marker is written.
 *
 * This is NOT a full browser HTTP POST, independent review or audited-API E2E.
 * It is a stronger prerequisite than mocked service/unit tests.
 */
import Module from 'module';
import { randomUUID } from 'node:crypto';
import mssql from 'mssql';

const loader = Module as unknown as {
  _load: (name: string, parent: unknown, isMain: boolean) => unknown;
};
const original = loader._load;
loader._load = function testingServerOnly(name, parent, isMain) {
  if (name === 'server-only') return {};
  return original.call(loader, name, parent, isMain);
};

// Typed as string so the defensive production check survives the staging contract's narrowing.
const PRODUCTION_DB: string = 'last132';

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw new Error('CUT-248-TRANSACTION-E2E: ' + label);
  console.log('PASS: ' + label);
}

async function main(): Promise<void> {
  if(process.env.DRVO_REFERRAL_ROLLBACK_TEST!=='1'||process.env.DB_SERVER!=='127.0.0.1'||process.env.DB_PORT!=='14330'||process.env.DB_DATABASE!=='last132_agent'||process.env.DB_USER!=='drvo_agent'||process.env.CLOUD_DB_SERVER!=='127.0.0.1'||process.env.CLOUD_DB_PORT!=='14330'||process.env.CLOUD_DB_NAME!=='last132_agent'||process.env.CLOUD_DB_USER!=='drvo_agent')throw Error('REFERRAL_STAGING_CONTRACT_REQUIRED');
  const password = process.env.DRVO_STAGING_DB_PASSWORD;
  check(password, 'dedicated staging credentials supplied');
  check(process.env.DB_DATABASE !== PRODUCTION_DB &&
    process.env.CLOUD_DB_NAME !== PRODUCTION_DB, 'production environment refused');
  Object.assign(process.env, {
    DB_SERVER: '127.0.0.1', DB_PORT: '14330',
    DB_DATABASE: 'last132_agent', DB_USER: 'drvo_agent', DB_PASSWORD: password,
    DB_ENCRYPT: 'false', DB_TRUST_SERVER_CERTIFICATE: 'true',
    CLOUD_DB_SERVER: '127.0.0.1', CLOUD_DB_PORT: '14330',
    CLOUD_DB_NAME: 'last132_agent', CLOUD_DB_USER: 'drvo_agent',
    CLOUD_DB_PASSWORD: password, CLOUD_DB_ENCRYPT: 'false', CLOUD_DB_TRUST_CERT: 'true',
    DECEMBER_EXAM_STAGING_CHECKOUT_ENABLED:'false',
    DECEMBER_EXAM_PRODUCTION_CHECKOUT_ENABLED:'false',
    DECEMBER_EXAM_STAGING_REFERRAL_ENABLED:'false',
    DECEMBER_EXAM_PRODUCTION_REFERRAL_ENABLED:'false',
    DRVO_DYNAMIC_REFERRAL_ROLLBACK_TEST:'1',
    POS_REFERRAL_CHECKOUT_ENABLED: 'true',
    POS_REFERRAL_REDEEM_ENABLED: 'true',
    POS_REFERRAL_REVERSAL_ENABLED: 'true',
    POS_SALE_IDEMPOTENCY_ENABLED: 'true',
    WHATSAPP_INTEGRATION_ENABLED: 'false',
    WHATSAPP_SALE_ENABLED: 'false',
    WHATSAPP_EMPLOYEE_SALE_ENABLED: 'false',
    WHATSAPP_FIRST_TIME_ENABLED: 'false',
  });

  const { getPool, closePool, sql } = await import('../../src/lib/db');
  const { executeLegacySaleCreateTransaction } =
    await import('../../src/apps/pos/internal/legacySaleCreateAdapter');
  const { executeInRouteSaleCreateTransaction } =
    await import('../../src/lib/sales/legacyRouteSaleCreate');
  const { computeInvoiceItemsTotals } = await import('../../src/lib/sales/service-line-totals');
  const { resolveSplitPaymentConfig } = await import('../../src/lib/clearingMethod');
  const { priceFirstVisitReferral, priceReferralRewardVoucher } =
    await import('../../src/lib/referrals/referralCheckoutPolicy');
  const { reverseReferralInvoiceOnFullRefund,getReferralRefundAuditSnapshot } =
    await import('../../src/lib/referrals/referralInvoiceRefund.service');
  const { reserveSaleRequest, completeSaleRequest, createSaleIdempotencyIntent } = await import('../../src/lib/sales/saleRequestIdempotency.service');
  const {enrollRollbackReferralWriterTransaction}=await import('../../src/lib/referrals/programWriterRollbackGuard');
  const {readReferralProgramSelection}=await import('../../src/lib/referrals/programSelectionFixtureRepository');
  const {disposableReferralQuote}=await import('../../src/lib/referrals/programSaleFixtureTransaction');
  const {permanentReferralPreset}=await import('../../src/lib/referrals/programRules');
  const {priceReferralAtBasisPoints}=await import('../../src/lib/referrals/referralCheckoutPolicy');
  const {priceReferralCredit}=await import('../../src/lib/referrals/programCreditPricing');
  const {readRollbackReferralCredit}=await import('../../src/lib/referrals/programCreditFixtureLedger');
  const { deleteSale } = await import('../../src/apps/pos/public');

  const db = await getPool();
  let tx: mssql.Transaction | null = null;
  let wasRolledBack = false;
  const insertedClientIds: number[] = [];
  const writtenInvIds: number[] = [];
  const requestIds: string[] = [];
  let tenantId = '';
  try {
    const identity = await db.request().query('SELECT DB_NAME() AS DbName, SUSER_SNAME() AS LoginName;');
    check(identity.recordset[0]?.DbName === 'last132_agent' &&
      String(identity.recordset[0]?.LoginName).toLowerCase() === 'drvo_agent',
      'staging SQL identity matches exact database and user');

    const splitCfg = await resolveSplitPaymentConfig(db);
    // Prefer a genuinely owned clearing account; do not change shared settings to pass a test.
    const fixture = await db.request().input('clearing',sql.Int,splitCfg.clearingMethodId).query(`
      SELECT TOP (1)
        sm.ID AS ShiftMoveID, sm.BranchID, sm.BusinessDayID,
        sm.UserID, t.TenantId,
        CONVERT(varchar(10), nd.NewDay, 23) AS BusinessDate,
        b.BranchName
      FROM dbo.TblShiftMove sm
      JOIN dbo.TblNewDay nd ON nd.ID = sm.BusinessDayID AND nd.BranchID = sm.BranchID
      JOIN dbo.TblBranch b ON b.BranchID = sm.BranchID
      JOIN dbo.Location l ON l.LegacyBranchId = sm.BranchID
      JOIN dbo.Tenant t ON t.TenantId = l.TenantId
      WHERE sm.Status = 1 AND nd.Status = 1 AND l.Status=N'active' AND t.Status=N'active'
        AND EXISTS (
          SELECT 1 FROM dbo.TblPro p
          WHERE p.TenantId = t.TenantId AND ISNULL(p.isDeleted, 0) = 0
            AND ISNULL(p.SPrice1, 0) > 0
        )
      ORDER BY CASE WHEN EXISTS(SELECT 1 FROM dbo.TblPaymentMethods pm WHERE pm.PaymentID=@clearing AND pm.TenantId=t.TenantId) THEN 0 ELSE 1 END, sm.ID DESC;
    `);
    const owned = fixture.recordset[0];
    check(owned && Number(owned.ShiftMoveID) > 0, 'staging has an open tenant-owned shift');
    tenantId = String(owned.TenantId);
    const branchId = Number(owned.BranchID);
    const userId = Number(owned.UserID);
    const shiftMoveId = Number(owned.ShiftMoveID);
    const businessDayId = Number(owned.BusinessDayID);
    const businessDate = String(owned.BusinessDate);
    const branchName = String(owned.BranchName || 'staging');

    const catalog = await db.request()
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .query(`
        SELECT TOP 1 p.ProID, CAST(p.SPrice1 AS decimal(10, 2)) AS Price,
          e.EmpID
        FROM dbo.TblPro p
        JOIN dbo.TblCat c ON c.CatID = p.CatID
        JOIN dbo.TblEmp e ON e.TenantId = p.TenantId AND ISNULL(e.isActive, 0) = 1
        WHERE p.TenantId = @tenantId AND ISNULL(p.isDeleted, 0) = 0
          AND p.SPrice1 > 0
          AND ISNULL(p.Bonus,0)=0
          AND LOWER(LTRIM(RTRIM(ISNULL(c.CatType, N'')))) <> N'pro'
          AND LOWER(LTRIM(RTRIM(ISNULL(p.ProType, N'')))) NOT IN (N'pro', N'product')
        ORDER BY p.ProID, e.EmpID;
      `);
    check(catalog.recordset.length === 1, 'staging tenant has real non-retail service and employee');
    const service = catalog.recordset[0];
    const price = Number(service.Price);
    const proId = Number(service.ProID);
    const empId = Number(service.EmpID);
    check(Number.isFinite(price) && price > 0, 'positive catalog list price');

    const clearingOwned=await db.request().input('tenantId',sql.UniqueIdentifier,tenantId).input('clearing',sql.Int,splitCfg.clearingMethodId).query(`SELECT PaymentID FROM dbo.TblPaymentMethods WHERE TenantId=@tenantId AND PaymentID=@clearing;`);
    const splitReady=clearingOwned.recordset.length===1;
    if(!splitReady)console.warn('BLOCKER: configured clearing method is not tenant-owned; actual single-payment lifecycle will run, mixed payment remains release-blocked');
    // Two *tenant-owned* methods: a global TOP 2 can otherwise silently
    // exercise foreign accounts and give false financial readiness evidence.
    const methods = await db.request()
      .input('clearing', sql.Int, splitCfg.clearingMethodId)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .query(`SELECT TOP 2 PaymentID FROM dbo.TblPaymentMethods
        WHERE TenantId=@tenantId AND PaymentID <> @clearing ORDER BY PaymentID;`);
    check(methods.recordset.length === 2,
      'two tenant-owned payment methods for split-payment proof');
    const paymentA = Number(methods.recordset[0].PaymentID);
    const paymentB = Number(methods.recordset[1].PaymentID);

    tx = new sql.Transaction(db);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    const localTx = tx;
    await enrollRollbackReferralWriterTransaction(localTx);
    const marker = 'CUT248-' + randomUUID().slice(0, 8);
    async function newTestClient(suffix: string): Promise<number> {
      const created = await new sql.Request(localTx)
        .input('tenantId', sql.UniqueIdentifier, tenantId)
        .input('name', sql.NVarChar(50), marker + '-' + suffix)
        .query(`
          INSERT INTO dbo.TblClient (TenantId, Name, Notes, RegisterDate)
          OUTPUT INSERTED.ClientID AS ClientID
          VALUES (@tenantId, @name, N'CUT-248-ROLLBACK-ONLY', CAST(GETDATE() AS DATE));
        `);
      const id = Number(created.recordset[0]?.ClientID);
      check(Number.isSafeInteger(id) && id > 0, 'synthetic client allocated within rollback');
      insertedClientIds.push(id);
      return id;
    }
    const referrer = await newTestClient('owner');
    const referred = await newTestClient('referred');

    function pricing(discount: 'none' | 'first' | 'reward') {
      const lines = [{ sPrice: price, qty: 1, discountPercent: 0,
        discountValue: 0, bonus: 0 }];
      return discount === 'first'
        ? priceFirstVisitReferral(lines, { discountPercent: 0, discountValue: 0 })
        : discount === 'reward'
        ? priceReferralRewardVoucher(lines, { discountPercent: 0, discountValue: 0 })
        : computeInvoiceItemsTotals(lines, { discountPercent: 0, discountValue: 0 });
    }

    type SaleSpec = { clientId: number; writer: 'legacy' | 'extracted';
      discount: 'none' | 'first' | 'reward'; code?: string; voucherId?: number;
      split?: boolean;dynamicQuote?:ReturnType<typeof disposableReferralQuote>;voucherBps?:number;creditMinor?:number };
    async function paidSale(spec: SaleSpec) {
      const computed = spec.creditMinor!==undefined?priceReferralCredit([{sPrice:price,qty:1,bonus:0}],{},spec.creditMinor):spec.voucherBps!==undefined?priceReferralAtBasisPoints([{sPrice:price,qty:1,bonus:0}],{},spec.voucherBps):spec.dynamicQuote?priceReferralAtBasisPoints([{sPrice:price,qty:1,bonus:0}],{},spec.dynamicQuote.friendDiscountBps):pricing(spec.discount);
      const amount = computed.grandTotal;
      const half = Math.round((amount / 2) * 100) / 100;
      const paymentAllocations = spec.split
        ? [{ paymentMethodId: paymentA, amount: half },
          { paymentMethodId: paymentB, amount: Math.round((amount - half) * 100) / 100 }]
        : [{ paymentMethodId: paymentA, amount }];
      const inputPayload = {
        clientId: spec.clientId,
        items: [{ proId, empId, sPrice: price, qty: 1, bonus: 0,
          dis: 0, disVal: 0, notes: marker }],
        paymentAllocations, referralCode: spec.code ?? null,
        referralVoucherId: spec.voucherId ?? null,
        ...(spec.creditMinor!==undefined?{dynamicReferralQuote:{kind:'CREDIT_REDEMPTION',amountMinor:spec.creditMinor}}:spec.dynamicQuote?{dynamicReferralQuote:spec.dynamicQuote}:spec.voucherBps!==undefined?{dynamicReferralQuote:{kind:'VOUCHER_REDEMPTION',discountBps:spec.voucherBps}}:{}),
      };
      const rawRequestId = randomUUID();
      const intent = createSaleIdempotencyIntent({
        tenantId, userId, branchId, rawRequestId, payload: inputPayload,
      });
      check(intent, 'request ID and immutable tenant/actor/branch fingerprint exist');
      requestIds.push(rawRequestId);
      const reserved = await reserveSaleRequest(localTx, intent);
      check(reserved?.kind === 'new', 'new sale request reserves unique tenant key');
      const input = {
        ...inputPayload,
        idempotency: intent, tenantId, notes: marker, notes2: marker,
        payCash: spec.split ? half : amount,
        payVisa: spec.split ? Math.round((amount - half) * 100) / 100 : 0,
        computed, branchId, businessDayId, shiftMoveID: shiftMoveId,
        invDate: businessDate, userID: userId, splitCfg,
        activeAllocations: paymentAllocations, isSplitPayment: !!spec.split,
        headerPaymentMethodId: spec.split ? splitCfg.clearingMethodId : paymentA,
        branchName,
      };
      // Actual two separate production POS transaction executors, supplied
      // the single guarded outer transaction instead of committing themselves.
      const result = spec.writer === 'legacy'
        ? await executeInRouteSaleCreateTransaction(localTx, input)
        : await executeLegacySaleCreateTransaction(localTx, input);
      writtenInvIds.push(result.invID);
      // Both current writer cores own referral preparation and finalization.
      await completeSaleRequest(localTx, reserved, {
        invID: result.invID, invType: result.invType,
      });

      const persisted = await new sql.Request(localTx)
        .input('invId', sql.Int, result.invID)
        .query(`
          SELECT h.GrandTotal, h.Dis, h.Payment, h.PayDue,
            (SELECT SUM(p.PayValue) FROM dbo.TblinvServPayment p
             WHERE p.invID = h.invID AND p.invType = h.invType) AS PaymentRows,
            (SELECT COUNT(*) FROM dbo.TblinvServPayment p
             WHERE p.invID = h.invID AND p.invType = h.invType) AS PaymentCount,
            (SELECT COUNT(*) FROM dbo.TblCashMove m
             WHERE m.invID = h.invID AND m.invType = h.invType) AS CashRows
          FROM dbo.TblinvServHead h
          WHERE h.invID = @invId AND h.invType = N'مبيعات';
        `);
      const row = persisted.recordset[0];
      check(row && Number(row.GrandTotal) === amount &&
        Number(row.Payment) === amount && Number(row.PaymentRows) === amount &&
        Number(row.PayDue) <= 0, 'full paid invoice financial totals match exactly');
      check(Number(row.PaymentCount) === (spec.split ? 2 : 1),
        'single/split payment rows exactly match submitted allocation');
      check(Number(row.CashRows) > 0, 'sale creates cash movement in same SQL transaction');
      const duplicate = await reserveSaleRequest(localTx, intent);
      check(duplicate?.kind === 'replay' && duplicate.result.invID === result.invID,
        'same request key returns original invoice without another posting');
      return result.invID;
    }

    const source = await paidSale({
      clientId: referrer, writer: 'extracted', discount: 'none',
    });
    const codeRes = await new sql.Request(localTx)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('owner', sql.Int, referrer)
      .query(`
        SELECT Code, ActivatedAtUtc FROM dbo.TblReferralCustomerCode
        WHERE TenantId = @tenantId AND ReferrerClientID = @owner;
      `);
    check(codeRes.recordset.length === 1 &&
      codeRes.recordset[0].ActivatedAtUtc != null, 'first paid sale activates genuine CUT referral code');
    const code = String(codeRes.recordset[0].Code);

    // The combined candidate must reject stacking at both authoritative
    // transaction executors even if a caller bypasses HTTP validation.
    // Use only the already-created synthetic customer and rollback transaction.
    async function rejectedEffects(){
      const q=await new sql.Request(localTx).input('tenant',sql.UniqueIdentifier,tenantId)
        .input('client',sql.Int,referred).query(`
          SELECT
            (SELECT COUNT(*) FROM dbo.TblinvServHead WHERE ClientID=@client) Heads,
            (SELECT COUNT(*) FROM dbo.TblCashMove WHERE ClientID=@client) CashRows,
            (SELECT COUNT(*) FROM dbo.TblReferralVisitClaim WHERE TenantId=@tenant AND ReferredClientID=@client) Claims
        `);
      return JSON.stringify(q.recordset[0]);
    }
    const beforeRejected=await rejectedEffects();
    const mixedComputed=pricing('first');
    const mixedAllocations=[{paymentMethodId:paymentA,amount:mixedComputed.grandTotal}];
    const mixedInput={
      tenantId,clientId:referred,referralCode:code,referralVoucherId:null,
      cutClubVoucherCode:'CUT-'+'0'.repeat(40), // invalid synthetic code; must reject BEFORE lookup
      items:[{proId,empId,sPrice:price,qty:1,bonus:0,dis:0,disVal:0,notes:marker}],
      notes:marker,notes2:marker,payCash:mixedComputed.grandTotal,payVisa:0,
      paymentAllocations:mixedAllocations,computed:mixedComputed,branchId,businessDayId,shiftMoveID:shiftMoveId,
      invDate:businessDate,userID:userId,splitCfg,activeAllocations:mixedAllocations,isSplitPayment:false,
      headerPaymentMethodId:paymentA,branchName,
    };
    for(const writer of [executeInRouteSaleCreateTransaction,executeLegacySaleCreateTransaction]){
      let rejected=false;
      try{await writer(localTx,mixedInput);}catch(error){
        rejected=error instanceof Error&&error.message==='CUT_CLUB_VOUCHER_DISCOUNT_CONFLICT';
      }
      check(rejected,'combined reward/referral stacking rejected by authoritative POS writer');
      check(await rejectedEffects()===beforeRejected,'rejected stacking leaves invoice, cash and claim counts unchanged');
    }

    // Synthetic referred customer has no other invoices or cash activity.
    // Include negative Treasury reversal rows even when ClientID is null;
    // their ReversalOfCashMoveId points to the original synthetic movement.
    async function referredCashNet() {
      const q=await new sql.Request(localTx).input('branch',sql.Int,branchId).input('client',sql.Int,referred).query(`
        SELECT m.PaymentMethodID AS MethodID,
          SUM(CASE WHEN m.inOut=N'in' THEN ISNULL(m.GrandTolal,0) WHEN m.inOut=N'out' THEN -ISNULL(m.GrandTolal,0) ELSE 0 END) AS Net,
          SUM(CASE WHEN m.inOut NOT IN(N'in',N'out') OR m.inOut IS NULL OR m.PaymentMethodID IS NULL THEN 1 ELSE 0 END) AS Invalid
        FROM dbo.TblCashMove m
        LEFT JOIN dbo.TblCashMove original ON original.ID=m.ReversalOfCashMoveId
        WHERE m.BranchID=@branch AND (m.ClientID=@client OR (original.ClientID=@client AND original.BranchID=@branch))
        GROUP BY m.PaymentMethodID;
      `);
      check(q.recordset.every(row=>Number(row.Invalid)===0),'synthetic cash rows have valid payment directions');
      return new Map<number,number>(q.recordset.map(row=>[Number(row.MethodID),Number(row.Net)]));
    }
    const referredInitialNet=await referredCashNet();
    check([...referredInitialNet.values()].every(n=>n===0),'synthetic referred customer starts with zero treasury balances');
    const referralInv = await paidSale({
      clientId: referred, writer: 'legacy', discount: 'first', code, split: splitReady,
    });
    const firstAmount=pricing('first').grandTotal;
    const firstCash=await referredCashNet();
    const firstHalf=Math.round(firstAmount/2*100)/100;
    check((firstCash.get(paymentA)??0)===(splitReady?firstHalf:firstAmount),'first real payment method received exact allocation');
    if(splitReady){
      check((firstCash.get(splitCfg.clearingMethodId)??0)===0,'split clearing account nets to zero after sale');
      check((firstCash.get(paymentB)??0)===Math.round((firstAmount-firstHalf)*100)/100,'second real payment method received exact allocation');
    }
    check(Math.round([...firstCash.values()].reduce((sum,n)=>sum+n,0)*100)===Math.round(firstAmount*100),'total signed treasury balance equals collected referral amount');
    const award = await new sql.Request(localTx)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('referredId', sql.Int, referred)
      .query(`
        SELECT c.ClaimID, c.Status AS ClaimStatus, v.VoucherID, v.Status AS VoucherStatus,
          c.FirstPaidInvID
        FROM dbo.TblReferralVisitClaim c
        INNER JOIN dbo.TblReferralDiscountVoucher v
          ON v.TenantId = c.TenantId AND v.ClaimID = c.ClaimID
        WHERE c.TenantId = @tenantId AND c.ReferredClientID = @referredId;
      `);
    check(award.recordset.length === 1 &&
      award.recordset[0].ClaimStatus === 'APPLIED' &&
      award.recordset[0].VoucherStatus === 'ACTIVE' &&
      Number(award.recordset[0].FirstPaidInvID) === referralInv,
      '50% paid sale creates exactly one APPLIED claim and ACTIVE 20% voucher');
    const voucherId = Number(award.recordset[0].VoucherID);

    const voucherInv = await paidSale({
      clientId: referrer, writer: 'extracted', discount: 'reward', voucherId,
    });
    const spent = await new sql.Request(localTx)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('voucherId', sql.BigInt, voucherId)
      .query(`
        SELECT Status, UsedInvID FROM dbo.TblReferralDiscountVoucher
        WHERE TenantId = @tenantId AND VoucherID = @voucherId;
      `);
    check(spent.recordset[0]?.Status === 'USED' &&
      Number(spent.recordset[0]?.UsedInvID) === voucherInv,
      'referrer spends same 20% voucher once on a subsequent paid invoice');

    async function fullRefund(invId: number) {
      const result = await reverseReferralInvoiceOnFullRefund(localTx, {
        tenantId, invoiceId: invId, actorUserId:userId,
      });
      await deleteSale(localTx, invId, branchId, userId);
      check(result, 'refund transitions and stock/cash reversal share SQL transaction');
    }
    await fullRefund(referralInv);
    const refundedCash=await referredCashNet();
    check([...refundedCash.values()].every(n=>n===0),'refunded referral leaves zero net balance on every payment method, including clearing');
    const preserved = await new sql.Request(localTx)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('id', sql.BigInt, voucherId)
      .query(`SELECT v.Status AS VoucherStatus, c.Status AS ClaimStatus
        FROM dbo.TblReferralDiscountVoucher v
        INNER JOIN dbo.TblReferralVisitClaim c ON c.ClaimID = v.ClaimID
        WHERE v.TenantId = @tenantId AND v.VoucherID = @id;`);
    check(preserved.recordset[0]?.VoucherStatus === 'USED' &&
      preserved.recordset[0]?.ClaimStatus === 'REVERSED',
      'refund source sale reverses claim but keeps already-earned voucher');
    await fullRefund(voucherInv);
    const restored = await new sql.Request(localTx)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('id', sql.BigInt, voucherId)
      .query(`SELECT Status, UsedInvID FROM dbo.TblReferralDiscountVoucher
        WHERE TenantId = @tenantId AND VoucherID = @id;`);
    check(restored.recordset[0]?.Status === 'ACTIVE' &&
      restored.recordset[0]?.UsedInvID == null,
      'refund redeemed sale restores same voucher exactly once');
    const dynamicProgram=randomUUID();
    const {tenantId:ignoredTenant,programId:ignoredProgram,version:ignoredVersion,enabled:ignoredEnabled,...rules}=permanentReferralPreset(tenantId);
    const dynamicRules={...rules,priority:100000,branchIds:[branchId],serviceIds:[proId],referrerSegments:['PAID_CUSTOMER'],
      inviteeSegments:['NO_PAID_VISITS'],friendDiscountBps:3500,reward:{kind:'PER_REFERRAL',unit:'VOUCHER_BPS',amount:2500}};
    await new sql.Request(localTx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,dynamicProgram)
      .input('actor',sql.Int,userId).input('rules',sql.NVarChar(sql.MAX),JSON.stringify(dynamicRules)).query(`
      INSERT dbo.ReferralProgramDraftVersion(TenantId,ProgramId,Version,Name,RulesJson,CreatedByUserId)
       VALUES(@tenant,@program,1,N'CUT248 rollback dynamic',@rules,@actor);
      INSERT dbo.ReferralProgramLifecycleEvent(TenantId,ProgramId,Revision,ProgramVersion,Action,State,ActorUserId)
       VALUES(@tenant,@program,1,1,N'APPROVE',N'APPROVED',@actor);`);
    for(const writer of ['legacy','extracted'] as const){
      const invitee=await newTestClient('dynamic-'+writer);
      const selection=await readReferralProgramSelection(localTx,{tenantId,clientId:invitee,branchId,code,
       lines:[{proId,sPrice:price,qty:1,bonus:0}]});
      check(selection.kind==='MATCH'&&selection.programId===dynamicProgram,'dynamic rollback program selected from actual paid facts');
      const dynamicQuote=disposableReferralQuote(selection);
      const inv=await paidSale({clientId:invitee,writer,discount:'first',code,dynamicQuote,split:writer==='extracted'&&splitReady});
      const evidence=await new sql.Request(localTx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,dynamicProgram).input('inv',sql.Int,inv).query(`
       SELECT a.AwardUnits,a.ProgramVersion,a.LifecycleRevision,v.VoucherID,v.DiscountPercent,h.Dis,h.GrandTotal
       FROM dbo.ReferralProgramAllocation a JOIN dbo.TblReferralDiscountVoucher v ON v.TenantId=a.TenantId AND v.AllocationClaimID=a.ClaimID
       JOIN dbo.TblinvServHead h ON h.invID=a.InvoiceID AND h.invType=N'مبيعات'
       WHERE a.TenantId=@tenant AND a.ProgramId=@program AND a.InvoiceID=@inv AND v.Status=N'ACTIVE';`);
      const ev=evidence.recordset[0];
      check(evidence.recordset.length===1&&Number(ev.AwardUnits)===2500&&Number(ev.DiscountPercent)===25&&Number(ev.Dis)===35&&
       Math.round(Number(ev.GrandTotal)*100)===dynamicQuote.grandTotalMinor&&Number(ev.ProgramVersion)===1&&Number(ev.LifecycleRevision)===1,
       writer+' actual writer creates exact 35% sale and one 25% reward');
      const dynamicVoucherId=Number(ev.VoucherID);
      await fullRefund(inv);
      // The earned voucher survives its source refund and retains its original 25%.
      const redemption=await paidSale({clientId:referrer,writer,discount:'reward',voucherId:dynamicVoucherId,voucherBps:2500,split:writer==='legacy'&&splitReady});
      const state=async()=> (await new sql.Request(localTx).input('tenant',sql.UniqueIdentifier,tenantId).input('voucher',sql.BigInt,dynamicVoucherId).query(`
        SELECT v.Status,v.UsedInvID,v.DiscountPercent,c.Status AS ClaimStatus
        FROM dbo.TblReferralDiscountVoucher v JOIN dbo.TblReferralVisitClaim c ON c.TenantId=v.TenantId AND c.ClaimID=v.ClaimID
        WHERE v.TenantId=@tenant AND v.VoucherID=@voucher;`)).recordset[0];
      const used=await state();
      check(used?.Status==='USED'&&Number(used.UsedInvID)===redemption&&Number(used.DiscountPercent)===25&&used.ClaimStatus==='REVERSED',
        writer+' uses original 25% voucher after source refund');
      await fullRefund(redemption);
      const returned=await state();
      check(returned?.Status==='ACTIVE'&&returned.UsedInvID==null&&Number(returned.DiscountPercent)===25,
        writer+' restores same 25% voucher after redemption refund');
    }
    // Keep the previous voucher rules immutable; pause before a distinct monthly credit program.
    const creditProgram=randomUUID();
    const creditRules={...dynamicRules,reward:{kind:'MONTHLY_TIERS',unit:'CREDIT_MINOR',tiers:[{count:1,total:2000},{count:2,total:4500},{count:3,total:7500}]}};
    await new sql.Request(localTx).input('tenant',sql.UniqueIdentifier,tenantId).input('prior',sql.UniqueIdentifier,dynamicProgram)
      .input('program',sql.UniqueIdentifier,creditProgram).input('actor',sql.Int,userId).input('rules',sql.NVarChar(sql.MAX),JSON.stringify(creditRules)).query(`
      INSERT dbo.ReferralProgramLifecycleEvent(TenantId,ProgramId,Revision,ProgramVersion,Action,State,ActorUserId)
       VALUES(@tenant,@prior,2,1,N'PAUSE',N'PAUSED',@actor);
      INSERT dbo.ReferralProgramDraftVersion(TenantId,ProgramId,Version,Name,RulesJson,CreatedByUserId)
       VALUES(@tenant,@program,1,N'CUT248 rollback monthly credit',@rules,@actor);
      INSERT dbo.ReferralProgramLifecycleEvent(TenantId,ProgramId,Revision,ProgramVersion,Action,State,ActorUserId)
       VALUES(@tenant,@program,1,1,N'APPROVE',N'APPROVED',@actor);`);
    const balance=()=>readRollbackReferralCredit(localTx,{tenantId,clientId:referrer});
    for(const [index,expectedTotal] of [2000,4500,7500].entries()){
      const invitee=await newTestClient('credit-'+index);
      const selected=await readReferralProgramSelection(localTx,{tenantId,clientId:invitee,branchId,code,lines:[{proId,sPrice:price,qty:1,bonus:0}]});
      check(selected.kind==='MATCH'&&selected.programId===creditProgram,'monthly credit program selected');
      const inv=await paidSale({clientId:invitee,writer:index%2?'extracted':'legacy',discount:'first',code,dynamicQuote:disposableReferralQuote(selected)});
      const earned=await balance();
      check(earned.earnedMinor===expectedTotal&&earned.availableMinor===expectedTotal&&earned.spentMinor===0,'exact cumulative credit '+expectedTotal);
      await fullRefund(inv);
      check((await balance()).earnedMinor===expectedTotal,'source refund preserves gross credit in rollback policy test');
    }
    const spendMinor=Math.min(3000,Math.round(price*100)-1);
    check(spendMinor>0,'catalog price supports positive credit discount and payment');
    for(const writer of ['legacy','extracted'] as const){
      const inv=await paidSale({clientId:referrer,writer,discount:'none',creditMinor:spendMinor,split:writer==='extracted'&&splitReady});
      const used=await balance();
      check(used.earnedMinor===7500&&used.spentMinor===spendMinor&&used.availableMinor===7500-spendMinor,writer+' exact credit debit');
      const snapshot=await getReferralRefundAuditSnapshot(localTx,tenantId,inv);
      check(snapshot?.creditSpend?.clientId===referrer&&snapshot.creditSpend.amountMinor===spendMinor&&!snapshot.creditSpend.restored,'credit pre-refund audit snapshot matches immutable spend');
      await fullRefund(inv);
      const returned=await balance();
      check(returned.earnedMinor===7500&&returned.spentMinor===0&&returned.availableMinor===7500,writer+' exact credit restoration');
    }
    // Exercise the same existing wallet ledger through both actual sale writers.
    // The synthetic owner is the only wallet we may provision in this transaction.
    const coinProgram=randomUUID();
    const coinRules={...dynamicRules,reward:{kind:'MONTHLY_TIERS',unit:'COINS',tiers:[{count:1,total:20},{count:2,total:45},{count:3,total:75}]}};
    await new sql.Request(localTx).input('tenant',sql.UniqueIdentifier,tenantId).input('prior',sql.UniqueIdentifier,creditProgram)
      .input('program',sql.UniqueIdentifier,coinProgram).input('actor',sql.Int,userId).input('rules',sql.NVarChar(sql.MAX),JSON.stringify(coinRules)).query(`
      INSERT dbo.ReferralProgramLifecycleEvent(TenantId,ProgramId,Revision,ProgramVersion,Action,State,ActorUserId)
       VALUES(@tenant,@prior,2,1,N'PAUSE',N'PAUSED',@actor);
      INSERT dbo.ReferralProgramDraftVersion(TenantId,ProgramId,Version,Name,RulesJson,CreatedByUserId)
       VALUES(@tenant,@program,1,N'CUT248 rollback monthly coins',@rules,@actor);
      INSERT dbo.ReferralProgramLifecycleEvent(TenantId,ProgramId,Revision,ProgramVersion,Action,State,ActorUserId)
       VALUES(@tenant,@program,1,1,N'APPROVE',N'APPROVED',@actor);`);
    check(insertedClientIds.includes(referrer),'coin wallet fixture owner is synthetic');
    await new sql.Request(localTx).input('tenant',sql.UniqueIdentifier,tenantId).input('owner',sql.Int,referrer).query(`
      IF NOT EXISTS(SELECT 1 FROM dbo.TblClient c WHERE c.ClientID=@owner AND c.TenantId=@tenant AND c.Notes=N'CUT-248-ROLLBACK-ONLY')
        THROW 51000,'Unexpected coin fixture owner',1;
      IF NOT EXISTS(SELECT 1 FROM dbo.TblClientLoyalty WHERE ClientID=@owner)
      BEGIN
        DECLARE @tier INT=(SELECT TOP(1) TierID FROM dbo.TblLoyaltyTier WHERE IsActive=1 ORDER BY MinLifetimePoints,TierID);
        IF @tier IS NULL THROW 51000,'No active loyalty tier for staging fixture',1;
        INSERT dbo.TblClientLoyalty(ClientID,TierID,PointsBalance,LifetimeEarnedPoints,IsActive)
          VALUES(@owner,@tier,10.25,50,1);
      END;`);
    const coinBalance=async()=>{
      const q=await new sql.Request(localTx).input('tenant',sql.UniqueIdentifier,tenantId).input('owner',sql.Int,referrer).query(`
        SELECT w.ClientLoyaltyID,w.PointsBalance,w.LifetimeEarnedPoints
        FROM dbo.TblClientLoyalty w JOIN dbo.TblClient c ON c.ClientID=w.ClientID
        WHERE c.TenantId=@tenant AND c.ClientID=@owner AND w.IsActive=1;`);
      check(q.recordset.length===1,'one active synthetic coin wallet');
      const v=q.recordset[0];return {id:Number(v.ClientLoyaltyID),balance:Math.round(Number(v.PointsBalance)*100),earned:Math.round(Number(v.LifetimeEarnedPoints)*100)};
    };
    const coinBefore=await coinBalance();
    check(Number.isSafeInteger(coinBefore.id)&&coinBefore.id>0&&Number.isSafeInteger(coinBefore.balance)&&Number.isSafeInteger(coinBefore.earned),'valid coin wallet baseline');
    for(const [index,expectedTotal] of [20,45,75,75].entries()){
      const writer=index%2?'extracted':'legacy';
      const invitee=await newTestClient('coins-'+index);
      const selected=await readReferralProgramSelection(localTx,{tenantId,clientId:invitee,branchId,code,lines:[{proId,sPrice:price,qty:1,bonus:0}]});
      check(selected.kind==='MATCH'&&selected.programId===coinProgram,'monthly coin program selected');
      const inv=await paidSale({clientId:invitee,writer,discount:'first',code,dynamicQuote:disposableReferralQuote(selected),split:writer==='extracted'&&splitReady});
      const delta=[20,25,30,0][index];
      const evidence=await new sql.Request(localTx).input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,coinProgram)
        .input('inv',sql.Int,inv).input('owner',sql.Int,referrer).query(`
        SELECT a.ClaimID,a.AwardUnits,l.LedgerID,l.ClientLoyaltyID,l.PointsDelta,l.PointsBefore,l.PointsAfter,l.SourceInvID,l.SourceInvType
        FROM dbo.ReferralProgramAllocation a LEFT JOIN dbo.TblLoyaltyPointLedger l
        ON l.IdempotencyKey=CONCAT(N'REFERRAL-ALLOC-',LOWER(CONVERT(nvarchar(36),a.TenantId)),N'-',a.ClaimID)
        WHERE a.TenantId=@tenant AND a.ProgramId=@program AND a.InvoiceID=@inv AND a.ReferrerClientID=@owner AND a.RewardUnit=N'COINS';`);
      const row=evidence.recordset[0];
      check(evidence.recordset.length===1&&Number(row.AwardUnits)===delta&&
        (delta===0?row.LedgerID==null:Number(row.LedgerID)>0&&Number(row.ClientLoyaltyID)===coinBefore.id&&Number(row.PointsDelta)===delta&&
        Number(row.SourceInvID)===inv&&row.SourceInvType==='مبيعات'&&Math.round(Number(row.PointsBefore)*100)===coinBefore.balance+(expectedTotal-delta)*100&&
        Math.round(Number(row.PointsAfter)*100)===coinBefore.balance+expectedTotal*100),writer+' exact coin allocation and ledger delta; replay does not repost');
      const after=await coinBalance();
      check(after.id===coinBefore.id&&after.balance===coinBefore.balance+expectedTotal*100&&after.earned===coinBefore.earned+expectedTotal*100,
        writer+' exact cumulative coin wallet '+expectedTotal);
      const snapshot=await getReferralRefundAuditSnapshot(localTx,tenantId,inv);
      check(snapshot?.allocation?.unit==='COINS'&&snapshot.allocation.awardUnits===delta,'coin source refund audit evidence');
      // No commercial coin clawback/preservation policy is approved. Refuse refund
      // before any reversal and leave the enclosing rollback to remove all fixtures.
      let blocked=false;
      try{await reverseReferralInvoiceOnFullRefund(localTx,{tenantId,invoiceId:inv,actorUserId:userId});}
      catch(e){blocked=(e as {code?:string}).code==='REFERRAL_NOT_ELIGIBLE'&&e instanceof Error&&e.message.includes('النقاط');if(!blocked)throw e;}
      check(blocked,'unapproved coin source refund fails closed');
      check((await coinBalance()).balance===after.balance,'denied coin refund leaves balance unchanged');
    }
    await fullRefund(source);

    await localTx.rollback();
    wasRolledBack = true;
    tx = null;
    const after = await db.request()
      .input('owner', sql.Int, referrer)
      .input('referred', sql.Int, referred)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .query(`
        SELECT
          (SELECT COUNT(*) FROM dbo.TblClient
           WHERE ClientID IN (@owner, @referred)) AS Clients,
          (SELECT COUNT(*) FROM dbo.TblReferralCustomerCode
           WHERE TenantId = @tenantId AND ReferrerClientID = @owner) AS Codes,
          (SELECT COUNT(*) FROM dbo.TblReferralVisitClaim
           WHERE TenantId = @tenantId AND ReferredClientID = @referred) AS Claims,
          (SELECT COUNT(*) FROM dbo.TblReferralDiscountVoucher
           WHERE TenantId = @tenantId AND ReferrerClientID = @owner) AS Vouchers,
          (SELECT COUNT(*) FROM dbo.TblCashMove WHERE ClientID IN (@owner,@referred)) AS AllClientCashRows;
      `);
    const residual = after.recordset[0];
    check(Object.values(residual).every(x => Number(x) === 0),
      'all synthetic client/code/claim/voucher rows rolled back');
    for(const id of insertedClientIds){
      const r=await db.request().input('id',sql.Int,id).query('SELECT COUNT(*) n FROM dbo.TblClient WHERE ClientID=@id');
      check(Number(r.recordset[0].n)===0,'synthetic client rolled back');
    }
    const dynamicResidual=await db.request().input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,dynamicProgram).query(`SELECT
      (SELECT COUNT(*) FROM dbo.ReferralProgramDraftVersion WHERE TenantId=@tenant AND ProgramId=@program) drafts,
      (SELECT COUNT(*) FROM dbo.ReferralProgramLifecycleEvent WHERE TenantId=@tenant AND ProgramId=@program) lifecycle,
      (SELECT COUNT(*) FROM dbo.ReferralProgramAllocation WHERE TenantId=@tenant AND ProgramId=@program) allocations;`);
    check(Object.values(dynamicResidual.recordset[0]).every(x=>Number(x)===0),'dynamic program and allocation fully rolled back');
    const creditResidual=await db.request().input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,creditProgram).input('owner',sql.Int,referrer).query(`SELECT
      (SELECT COUNT(*) FROM dbo.ReferralProgramDraftVersion WHERE TenantId=@tenant AND ProgramId=@program) drafts,
      (SELECT COUNT(*) FROM dbo.ReferralProgramLifecycleEvent WHERE TenantId=@tenant AND ProgramId=@program) lifecycle,
      (SELECT COUNT(*) FROM dbo.ReferralProgramAllocation WHERE TenantId=@tenant AND ProgramId=@program) allocations,
      (SELECT COUNT(*) FROM dbo.ReferralProgramCreditSpend WHERE TenantId=@tenant AND ClientID=@owner) spends;`);
    check(Object.values(creditResidual.recordset[0]).every(x=>Number(x)===0),'monthly credit program and spends fully rolled back');
    const coinResidual=await db.request().input('tenant',sql.UniqueIdentifier,tenantId).input('program',sql.UniqueIdentifier,coinProgram).input('owner',sql.Int,referrer).query(`SELECT
      (SELECT COUNT(*) FROM dbo.ReferralProgramDraftVersion WHERE TenantId=@tenant AND ProgramId=@program) drafts,
      (SELECT COUNT(*) FROM dbo.ReferralProgramLifecycleEvent WHERE TenantId=@tenant AND ProgramId=@program) lifecycle,
      (SELECT COUNT(*) FROM dbo.ReferralProgramAllocation WHERE TenantId=@tenant AND ProgramId=@program) allocations,
      (SELECT COUNT(*) FROM dbo.TblClientLoyalty WHERE ClientID=@owner) wallets,
      (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger WHERE ClientID=@owner) ledger;`);
    check(Object.values(coinResidual.recordset[0]).every(x=>Number(x)===0),'monthly coin program, synthetic wallet and ledger fully rolled back');
    for (const invId of writtenInvIds) {
      const result = await db.request()
        .input('invId', sql.Int, invId)
        .query(`SELECT
          (SELECT COUNT(*) FROM dbo.TblinvServHead WHERE invID=@invId AND invType=N'مبيعات') AS Heads,
          (SELECT COUNT(*) FROM dbo.TblCashMove WHERE invID=@invId AND invType=N'مبيعات') AS Cash;`);
      check(Number(result.recordset[0].Heads) === 0 &&
        Number(result.recordset[0].Cash) === 0,
        'synthetic sale and cash records rolled back');
    }
    for (const requestId of requestIds) {
      const r = await db.request()
        .input('tenantId', sql.UniqueIdentifier, tenantId)
        .input('requestId', sql.UniqueIdentifier, requestId)
        .query(`SELECT COUNT(*) AS Cnt FROM dbo.TblPosSaleRequest
          WHERE TenantId=@tenantId AND RequestID=@requestId;`);
      check(Number(r.recordset[0].Cnt) === 0, 'synthetic request ledger key rolled back');
    }
    console.log('CUT-248 REAL SQL TRANSACTION 50/20, 2 WRITERS, PAYMENTS, REFUNDS PASS (single payment; split only if owned)');
    if(!splitReady)throw Error('REFERRAL_SPLIT_CONFIG_UNAVAILABLE: full staging split-payment acceptance remains BLOCKED; single-payment lifecycle and cleanup verified separately');
    console.log('CUT-248 TENANT-OWNED SPLIT PAYMENT PASS');
    console.log('No production writes, no persistent staging invoice/client/voucher/cash data.');
  } finally {
    if (tx && !wasRolledBack) {
      try { await tx.rollback(); } catch (err) {
        console.error('IMPORTANT: staging transaction rollback failed:',
          err instanceof Error ? err.message : 'unknown');
        process.exitCode = 1;
      }
    }
    await closePool();
  }
}
main().catch(err => {
  console.error('CUT-248 real SQL staging proof FAILED:',
    err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
