import 'server-only';
import { createHash } from 'node:crypto';
import type { ConnectionPool, Transaction, Request as SqlRequest } from 'mssql';
import { sql } from '@/lib/db';

export type SaleIdempotencyIntent = {
  tenantId: string;
  requestId: string;
  userId: number;
  branchId: number;
  fingerprint: string;
  zeroDecemberDiscountMinor?: number;
  cutClubVoucher?: {code:string;clientId:number;serviceId:number;originalPrice:number};
};

export class SaleIdempotencyError extends Error {
  constructor(
    public readonly code: 'IDEMPOTENCY_DISABLED' | 'IDEMPOTENCY_KEY_REQUIRED' |
      'IDEMPOTENCY_KEY_INVALID' | 'IDEMPOTENCY_SCHEMA_UNAVAILABLE' |
      'IDEMPOTENCY_CONFLICT' | 'IDEMPOTENCY_INCONSISTENT',
    message: string,
    public readonly status = 409,
  ) {
    super(message);
    this.name = 'SaleIdempotencyError';
  }
}

export function saleIdempotencyEnabled(): boolean {
  return process.env.POS_SALE_IDEMPOTENCY_ENABLED === 'true';
}
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;

export function createSaleIdempotencyIntent(input: {
  tenantId: string; userId: number; branchId: number;
  rawRequestId: unknown;
  /** The original client POST body; requestId is excluded from the digest. */
  payload: Record<string, unknown>;
}): SaleIdempotencyIntent | null {
  if (!saleIdempotencyEnabled()) {
    if (input.rawRequestId !== undefined && input.rawRequestId !== null) {
      throw new SaleIdempotencyError('IDEMPOTENCY_DISABLED',
        'حماية تكرار الفواتير غير مفعّلة؛ لم يتم حفظ الفاتورة', 503);
    }
    return null;
  }
  if (input.rawRequestId == null) {
    throw new SaleIdempotencyError('IDEMPOTENCY_KEY_REQUIRED',
      'يجب إعادة المحاولة بنفس معرّف الفاتورة', 400);
  }
  if (typeof input.rawRequestId !== 'string' || !UUID_V4.test(input.rawRequestId)) {
    throw new SaleIdempotencyError('IDEMPOTENCY_KEY_INVALID',
      'معرّف حفظ الفاتورة غير صالح', 400);
  }
  if (!input.tenantId || !Number.isInteger(input.userId) || input.userId <= 0 ||
      !Number.isInteger(input.branchId) || input.branchId <= 0) {
    throw new SaleIdempotencyError('IDEMPOTENCY_CONFLICT', 'جلسة الموظف أو الفرع غير صالحة', 403);
  }
  const { requestId: _ignored, ...originalPayload } = input.payload;
  // The same cashier JSON must replay exactly; changed services, payment,
  // coupon, notes or chosen customer require a new sale ID after resolution.
  const fingerprint = createHash('sha256').update(JSON.stringify({
    tenantId: input.tenantId,
    userId: input.userId,
    branchId: input.branchId,
    payload: originalPayload,
  })).digest('hex');
  const december = originalPayload.decemberExam as {expectedDiscountMinor?:unknown}|null|undefined;
  const discount = december?.expectedDiscountMinor;
  const zeroDecember = originalPayload.grandTotal === 0 && typeof discount === 'number' && Number.isSafeInteger(discount) && discount > 0;
  const rawVoucher=originalPayload.cutClubVoucherCode;
  let cutClubVoucher:SaleIdempotencyIntent['cutClubVoucher'];
  if(rawVoucher!=null&&rawVoucher!==''){
    const code=typeof rawVoucher==='string'?rawVoucher.trim().toUpperCase():'';
    const items=originalPayload.items;
    const line=Array.isArray(items)&&items.length===1?items[0]:null;
    const clientId=originalPayload.clientId;
    if(!/^[A-Z0-9-]{6,100}$/.test(code)||typeof clientId!=='number'||
      !Number.isSafeInteger(clientId)||clientId<=0||clientId>2147483647||
      !line||!Number.isSafeInteger(line.proId)||line.proId<=0||line.proId>2147483647||
      line.qty!==1||typeof line.sPrice!=='number'||!Number.isFinite(line.sPrice)||line.sPrice<=0||
      originalPayload.decemberExam!==undefined||originalPayload.referralCode!=null||originalPayload.referralVoucherId!=null)
      throw new SaleIdempotencyError('IDEMPOTENCY_KEY_INVALID','راجع العميل والخدمة وكود قسيمة CUT CLUB',400);
    cutClubVoucher={code,clientId,serviceId:line.proId,originalPrice:line.sPrice};
  }
  return {
    ...(cutClubVoucher?{cutClubVoucher}:{}),
    ...(zeroDecember ? {zeroDecemberDiscountMinor: discount} : {}),
    tenantId: input.tenantId, userId: input.userId,
    branchId: input.branchId, requestId: input.rawRequestId.toLowerCase(),
    fingerprint,
  };
}

type Row = {
  UserID: number; BranchID: number; PayloadHash: string;
  Status: string; InvID: number | null; InvType: string | null;
};
export type SaleReplay = { invID: number; invType: 'مبيعات'; replayed: true };
export type SaleReservation = { kind: 'new'; intent: SaleIdempotencyIntent } |
  { kind: 'replay'; result: SaleReplay };

function verify(row: Row, input: SaleIdempotencyIntent): void {
  if (Number(row.UserID) !== input.userId ||
      Number(row.BranchID) !== input.branchId ||
      String(row.PayloadHash).trim() !== input.fingerprint) {
    throw new SaleIdempotencyError(
      'IDEMPOTENCY_CONFLICT',
      'نفس معرّف الفاتورة مرتبط ببيانات أو موظف أو فرع مختلف', 409,
    );
  }
  if (row.Status !== 'COMMITTED' || !Number.isSafeInteger(Number(row.InvID)) ||
      Number(row.InvID) <= 0 || row.InvType !== 'مبيعات') {
    throw new SaleIdempotencyError('IDEMPOTENCY_INCONSISTENT',
      'طلب حفظ الفاتورة قيد المعالجة أو حالته غير مكتملة؛ لا تعيد إرسال فاتورة جديدة', 409);
  }
}

// Both pool and transaction are supported by the live-bound SQL driver.
// Represent that union without changing the driver or owning connection.
function requestForConnection(parent:ConnectionPool|Transaction):SqlRequest {
  const Request=sql.Request as new (parent:ConnectionPool|Transaction)=>SqlRequest;
  return new Request(parent);
}

async function schemaReady(executor: ConnectionPool | Transaction) {
  const r = await requestForConnection(executor).query(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.TblPosSaleRequest', N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblPosSaleRequest', N'RequestID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblPosSaleRequest', N'PayloadHash') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblPosSaleRequest', N'InvID') IS NOT NULL
    THEN 1 ELSE 0 END AS Ready;
  `);
  if (Number(r.recordset[0]?.Ready) !== 1) {
    throw new SaleIdempotencyError('IDEMPOTENCY_SCHEMA_UNAVAILABLE',
      'سجل حماية الفواتير غير جاهز', 503);
  }
}

async function confirmedInvoice(
  executor: ConnectionPool | Transaction,
  intent: SaleIdempotencyIntent,
  invID: number,
): Promise<SaleReplay> {
  const q = requestForConnection(executor)
    .input('tenantId', sql.UniqueIdentifier, intent.tenantId)
    .input('branchId', sql.Int, intent.branchId)
    .input('invId', sql.Int, invID);
  const zero = intent.zeroDecemberDiscountMinor;
  if (zero !== undefined) q.input('discountMinor', sql.BigInt, zero);
  const voucher=intent.cutClubVoucher;
  if(voucher){
    const ready=await requestForConnection(executor).query(`
      SELECT CASE WHEN DB_NAME()=N'last132_agent' AND SUSER_SNAME()=N'drvo_agent'
      AND OBJECT_ID(N'dbo.CutClubVoucherInvoiceClaim',N'U') IS NOT NULL THEN 1 ELSE 0 END AS Ready
    `);
    if(Number(ready.recordset[0]?.Ready)!==1)
      throw new SaleIdempotencyError('IDEMPOTENCY_SCHEMA_UNAVAILABLE','سجل قسائم CUT CLUB غير جاهز',503);
    q.input('voucherCode',sql.NVarChar(100),voucher.code)
      .input('clientId',sql.Int,voucher.clientId).input('serviceId',sql.Int,voucher.serviceId)
      .input('originalPrice',sql.Decimal(18,2),voucher.originalPrice);
  }
  const paidCondition = voucher ? `
    h.ClientID=@clientId AND h.GrandTotal=0 AND h.Payment=0 AND h.PayDue=0
    AND h.PayCash=0 AND h.PayVisa=0
    AND EXISTS(SELECT 1 FROM dbo.TblPaymentMethods pm
      WHERE pm.PaymentID=h.PaymentMethodID AND pm.TenantId=@tenantId
      AND pm.PaymentMethod=N'بدون تحصيل - CUT CLUB')
    AND (SELECT COUNT(*) FROM dbo.CutClubVoucherInvoiceClaim a
      WHERE a.InvID=h.invID)=1
    AND EXISTS(SELECT 1 FROM dbo.CutClubVoucherInvoiceClaim a
      JOIN dbo.TblClientInventory v ON v.InventoryID=a.InventoryID AND v.ClientID=a.ClientID
      JOIN dbo.TblClient c ON c.ClientID=a.ClientID AND c.TenantId=a.TenantId
      WHERE a.TenantId=@tenantId AND a.BranchID=@branchId AND a.InvID=h.invID
      AND a.ClientID=@clientId AND a.ServiceID=@serviceId AND a.Status=N'APPLIED'
      AND v.VoucherCode=@voucherCode AND v.Status=N'USED' AND v.UsedInvID=h.invID AND v.Quantity=1)
    AND (SELECT COUNT(*) FROM dbo.TblinvServDetail d WHERE d.invID=h.invID AND d.invType=h.invType)=1
    AND EXISTS(SELECT 1 FROM dbo.TblinvServDetail d WHERE d.invID=h.invID AND d.invType=h.invType
      AND d.ProID=@serviceId AND d.Qty=1 AND d.SPrice=@originalPrice AND d.SPriceAfterDis=0)
    AND NOT EXISTS(SELECT 1 FROM dbo.TblinvServPayment p WHERE p.invID=h.invID AND p.invType=h.invType)
    AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove m WHERE m.invID=h.invID AND m.invType=h.invType)
    AND NOT EXISTS(SELECT 1 FROM dbo.TreasuryMovementRegistry t
      WHERE t.IdempotencyKey=CONCAT(N'pos-sale:مبيعات:',h.invID)
        OR t.OriginalIdempotencyKey=CONCAT(N'pos-sale:مبيعات:',h.invID)
        OR t.SourceRef=CONCAT(N'pos-sale:',h.invID))
    AND NOT EXISTS(SELECT 1 FROM dbo.TblLoyaltyPointLedger l WHERE l.SourceInvID=h.invID)`
    : zero === undefined ? `h.GrandTotal > 0 AND h.Payment >= h.GrandTotal` : `
    h.GrandTotal=0 AND h.Payment=0 AND h.Dis=100 AND h.DisVal=@discountMinor/100.0
    AND EXISTS(SELECT 1 FROM dbo.CutOfferRedemption d JOIN dbo.CutOfferCampaign c
      ON c.TenantId=d.TenantId AND c.CampaignId=d.CampaignId
      WHERE d.TenantId=@tenantId AND d.InvoiceId=h.invID AND d.ClientId=h.ClientID
      AND c.Code=N'DECEMBER_EXAM_2026' AND d.PercentApplied=100
      AND d.DiscountMinor=@discountMinor AND d.EligibleSubtotalMinor=d.DiscountMinor
      AND h.SubTotal=d.EligibleSubtotalMinor/100.0)
    AND NOT EXISTS(SELECT 1 FROM dbo.TblinvServPayment p WHERE p.invID=h.invID AND p.invType=h.invType)
    AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove m WHERE m.invID=h.invID AND m.invType=h.invType)`;
  const r = await q.query(`
      SELECT TOP (1) h.invID
      FROM dbo.TblinvServHead h
      INNER JOIN dbo.Location l ON l.LegacyBranchId = h.BranchID
        AND l.TenantId = @tenantId
      WHERE h.invID = @invId AND h.invType = N'مبيعات'
        AND h.BranchID = @branchId AND ISNULL(h.isActive, N'no') = N'no'
        AND ${paidCondition}
        AND ISNULL(h.PayDue, 0) <= 0;
    `);
  if (r.recordset.length !== 1) {
    // A refunded/deleted invoice must never be silently recreated on retry.
    throw new SaleIdempotencyError('IDEMPOTENCY_INCONSISTENT',
      'الفاتورة القديمة أُلغيت أو تغيّرت؛ لا تُنشئها مرة ثانية بنفس الطلب', 409);
  }
  return { invID, invType: 'مبيعات', replayed: true };
}

function request(executor: ConnectionPool | Transaction, intent: SaleIdempotencyIntent) {
  if (!HASH.test(intent.fingerprint)) {
    throw new SaleIdempotencyError('IDEMPOTENCY_KEY_INVALID', 'بصمة الفاتورة غير صالحة', 400);
  }
  return requestForConnection(executor)
    .input('tenantId', sql.UniqueIdentifier, intent.tenantId)
    .input('requestId', sql.UniqueIdentifier, intent.requestId);
}

/** Early replay probe before checking whether original shift is still OPEN. */
export async function lookupCommittedSaleReplay(
  db: ConnectionPool,
  intent: SaleIdempotencyIntent | null,
): Promise<SaleReplay | null> {
  if (!intent) return null;
  await schemaReady(db);
  const r = await request(db, intent).query(`
    SELECT UserID, BranchID, PayloadHash, Status, InvID, InvType
    FROM dbo.TblPosSaleRequest
    WHERE TenantId = @tenantId AND RequestID = @requestId;
  `);
  if (r.recordset.length === 0) return null;
  if (r.recordset.length !== 1) {
    throw new SaleIdempotencyError('IDEMPOTENCY_INCONSISTENT',
      'طلب مكرر غير متطابق', 409);
  }
  const row = r.recordset[0] as Row;
  verify(row, intent);
  return confirmedInvoice(db, intent, Number(row.InvID));
}

/**
 * SERIALIZABLE transaction owner: reserve BEFORE stock/payment/cash/referral.
 * UPDLOCK,HOLDLOCK on the unique (TenantId, RequestID) key prevents races.
 * All PENDING reservations roll back on a failed sale; none stay committed.
 */
export async function reserveSaleRequest(
  tx: Transaction, intent: SaleIdempotencyIntent | null,
): Promise<SaleReservation | null> {
  if (!intent) return null;
  await schemaReady(tx);
  const r = await request(tx, intent).query(`
    SELECT UserID, BranchID, PayloadHash, Status, InvID, InvType
    FROM dbo.TblPosSaleRequest WITH (UPDLOCK, HOLDLOCK)
    WHERE TenantId = @tenantId AND RequestID = @requestId;
  `);
  if (r.recordset.length === 1) {
    const row = r.recordset[0] as Row;
    verify(row, intent);
    return { kind: 'replay', result: await confirmedInvoice(tx, intent, Number(row.InvID)) };
  }
  if (r.recordset.length !== 0) {
    throw new SaleIdempotencyError('IDEMPOTENCY_INCONSISTENT',
      'تعارض في سجل طلبات البيع', 409);
  }
  const created = await request(tx, intent)
    .input('userId', sql.Int, intent.userId)
    .input('branchId', sql.Int, intent.branchId)
    .input('fingerprint', sql.VarChar(64), intent.fingerprint)
    .query(`
      INSERT INTO dbo.TblPosSaleRequest
        (TenantId, RequestID, UserID, BranchID, PayloadHash, Status)
      VALUES (@tenantId, @requestId, @userId, @branchId, @fingerprint, N'PENDING');
    `);
  if (created.rowsAffected?.[0] !== 1) {
    throw new SaleIdempotencyError('IDEMPOTENCY_INCONSISTENT',
      'تعذر حجز رقم طلب الفاتورة', 409);
  }
  return { kind: 'new', intent };
}

/** Must execute after paid invoice+rewards are saved but BEFORE COMMIT. */
export async function completeSaleRequest(
  tx: Transaction,
  reservation: SaleReservation | null,
  invoice: { invID: number; invType: string },
): Promise<void> {
  if (!reservation || reservation.kind !== 'new') return;
  if (!Number.isSafeInteger(invoice.invID) || invoice.invID <= 0 || invoice.invType !== 'مبيعات') {
    throw new SaleIdempotencyError('IDEMPOTENCY_INCONSISTENT',
      'الفاتورة لم تكتمل فلا يمكن اعتماد طلبها', 409);
  }
  // Confirm persisted entitlement before marking the zero-sale request committed.
  if(reservation.intent.cutClubVoucher)
    await confirmedInvoice(tx,reservation.intent,invoice.invID);
  const r = await request(tx, reservation.intent)
    .input('fingerprint', sql.VarChar(64), reservation.intent.fingerprint)
    .input('invId', sql.Int, invoice.invID)
    .query(`
      UPDATE dbo.TblPosSaleRequest
      SET Status = N'COMMITTED', InvID = @invId, InvType = N'مبيعات',
          CompletedAtUtc = SYSUTCDATETIME()
      WHERE TenantId = @tenantId AND RequestID = @requestId
        AND PayloadHash = @fingerprint AND Status = N'PENDING'
        AND InvID IS NULL AND InvType IS NULL;
    `);
  if (r.rowsAffected?.[0] !== 1) {
    throw new SaleIdempotencyError('IDEMPOTENCY_INCONSISTENT',
      'حالة طلب حفظ الفاتورة تغيّرت؛ العملية هترجع بدون حفظ', 409);
  }
}
