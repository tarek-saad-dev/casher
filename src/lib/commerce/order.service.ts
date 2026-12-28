import 'server-only';
import { randomBytes } from 'crypto';
import { getPool, sql } from '@/lib/db';
import { applyInventoryMutation } from '@/lib/inventory/inventoryMutation.service';
import { toLocalEgyptMobile } from '@/lib/phone/egyptMobile';
import { deliveryEnabled, flatDeliveryFee, reservationMinutes } from './config';
import {
  availableQty, canTransition, chooseFulfillmentBranch, CommerceRuleError, FULFILLMENT_TYPES, HANDED_OVER_STATUSES,
  ORDER_STATUSES, orderNumberFor, PAYMENT_METHODS_LIVE, priceOrder, RESERVING_STATUSES,
  type FulfillmentType, type OrderStatus, type PaymentMethod,
} from './model';

type Tx = InstanceType<typeof sql.Transaction>;
type Row = Record<string, unknown>;

export type CreateOrderInput = {
  idempotencyKey: string;
  customerName: string;
  customerPhone: string;
  fulfillmentType: FulfillmentType;
  branchId: number | null;
  bookingCode: string | null;
  paymentMethod: PaymentMethod;
  address: { city?: string; area?: string; line?: string; notes?: string } | null;
  note: string | null;
  lines: Array<{ variantId: number; qty: number }>;
};

export function parseCreateOrderInput(body: unknown): CreateOrderInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const idem = text(b.idempotencyKey, 80);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(idem)) throw new CommerceRuleError('IDEMPOTENCY_REQUIRED', 'مفتاح الطلب ناقص');
  const name = text(b.customerName, 120);
  if (name.length < 2) throw new CommerceRuleError('NAME_REQUIRED', 'اكتب اسمك');
  const phone = toLocalEgyptMobile(b.customerPhone);
  if (!phone) throw new CommerceRuleError('PHONE_INVALID', 'رقم الموبايل مش صحيح');
  const ft = String(b.fulfillmentType ?? '') as FulfillmentType;
  if (!FULFILLMENT_TYPES.includes(ft)) throw new CommerceRuleError('FULFILLMENT_INVALID', 'اختار طريقة الاستلام');
  const pm = String(b.paymentMethod ?? '') as PaymentMethod;
  if (!PAYMENT_METHODS_LIVE.includes(pm)) throw new CommerceRuleError('PAYMENT_UNAVAILABLE', 'طريقة الدفع دي مش متاحة');
  if (ft === 'DELIVERY' && pm !== 'CASH_ON_DELIVERY') throw new CommerceRuleError('PAYMENT_MISMATCH', 'التوصيل بالدفع عند الاستلام بس دلوقتي');
  if (ft !== 'DELIVERY' && pm !== 'PAY_AT_BRANCH') throw new CommerceRuleError('PAYMENT_MISMATCH', 'الاستلام من الفرع والدفع هناك');
  const branchId = b.branchId == null ? null : Number(b.branchId);
  const bookingCode = typeof b.bookingCode === 'string' ? b.bookingCode.trim().toUpperCase() : null;
  if (ft !== 'DELIVERY' && !Number.isInteger(branchId)) throw new CommerceRuleError('BRANCH_REQUIRED', 'اختار الفرع');
  if (ft === 'PICKUP_WITH_BOOKING' && !(bookingCode && /^BK-[A-HJ-NP-Z2-9]{4,12}$/.test(bookingCode)))
    throw new CommerceRuleError('BOOKING_REQUIRED', 'اختار الحجز');
  const a = (b.address && typeof b.address === 'object' ? b.address : null) as Record<string, unknown> | null;
  const address = ft === 'DELIVERY'
    ? { city: text(a?.city, 80), area: text(a?.area, 120), line: text(a?.line, 400), notes: text(a?.notes, 400) }
    : null;
  if (address && (!address.city || !address.line)) throw new CommerceRuleError('ADDRESS_REQUIRED', 'اكتب العنوان');
  const rawLines = Array.isArray(b.lines) ? b.lines : [];
  const lines = rawLines.map((l) => {
    const o = (l && typeof l === 'object' ? l : {}) as Record<string, unknown>;
    return { variantId: Number(o.variantId), qty: Number(o.qty) };
  });
  if (lines.some((l) => !Number.isInteger(l.variantId) || l.variantId <= 0))
    throw new CommerceRuleError('LINE_INVALID', 'منتج مش معروف في السلة');
  return {
    idempotencyKey: idem, customerName: name, customerPhone: phone, fulfillmentType: ft,
    branchId: ft === 'DELIVERY' ? null : branchId, bookingCode: ft === 'PICKUP_WITH_BOOKING' ? bookingCode : null,
    paymentMethod: pm, address, note: text(b.note, 500) || null, lines,
  };
}

async function existingOrderByKey(tx: Tx, tenantId: string, key: string) {
  const r = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('k', sql.NVarChar(80), key)
    .query(`SELECT CommerceOrderID, OrderNumber, PublicToken, Status, GrandTotal FROM dbo.TblCommerceOrder WHERE TenantId=@t AND IdempotencyKey=@k`);
  return r.recordset[0] as Row | undefined;
}

/**
 * A booking can carry the order only if it is upcoming, live, at that branch and for the same phone.
 * Looked up by its public code (BK-…), never by a guessable id. Returns the BookingID.
 */
async function assertBookingFits(tx: Tx, bookingCode: string, branchId: number, phone: string): Promise<number> {
  const r = await new sql.Request(tx).input('code', sql.NVarChar(20), bookingCode).query(`
    SELECT TOP 2 b.BookingID, b.BranchID, b.Status, CONVERT(varchar(10), b.BookingDate, 23) AS BookingDate, c.Mobile
    FROM dbo.Bookings b LEFT JOIN dbo.TblClient c ON c.ClientID=b.ClientID WHERE b.BookingCode=@code`);
  if (r.recordset.length !== 1) throw new CommerceRuleError('BOOKING_NOT_USABLE', 'الحجز ده مينفعش نستلم معاه', 409);
  const row = r.recordset[0] as Row | undefined;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
  const live = row && !['cancelled', 'completed', 'converted', 'no_show'].includes(String(row.Status ?? '').toLowerCase());
  if (!row || !live || Number(row.BranchID) !== branchId || String(row.BookingDate) < today
    || toLocalEgyptMobile(row.Mobile) !== phone)
    throw new CommerceRuleError('BOOKING_NOT_USABLE', 'الحجز ده مينفعش نستلم معاه', 409);
  return Number(row.BookingID);
}

export type CreatedOrder = { orderId: number; orderNumber: string; token: string; status: string; grandTotal: number; branchId: number | null; replay: boolean };

export async function createOrder(tenantId: string, allowedBranchIds: number[], input: CreateOrderInput): Promise<CreatedOrder> {
  if (input.fulfillmentType === 'DELIVERY' && !deliveryEnabled())
    throw new CommerceRuleError('DELIVERY_UNAVAILABLE', 'التوصيل لسه مش متاح، استلم من الفرع', 409);
  const db = await getPool();
  const tx = new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
  try {
    const prior = await existingOrderByKey(tx, tenantId, input.idempotencyKey);
    if (prior) {
      await tx.commit();
      return { orderId: Number(prior.CommerceOrderID), orderNumber: String(prior.OrderNumber), token: String(prior.PublicToken),
        status: String(prior.Status), grandTotal: Number(prior.GrandTotal), branchId: null, replay: true };
    }
    const ids = input.lines.map((l) => l.variantId).join(',');
    const vr = await new sql.Request(tx).input('t', sql.UniqueIdentifier, tenantId).input('ids', sql.NVarChar(400), ids).query(`
      SELECT v.CommerceVariantID, v.ProID, v.MaxPerOrder, p.SPrice1, p.PPrice,
        ISNULL(NULLIF(LTRIM(RTRIM(p.ProNameAr)),N''),p.ProName) + ISNULL(N' ' + v.SizeLabelAr, N'') AS NameAr
      FROM dbo.TblCommerceVariant v
      JOIN dbo.TblCommerceProduct cp ON cp.CommerceProductID=v.CommerceProductID AND cp.TenantId=@t AND cp.Status=N'PUBLISHED'
      JOIN dbo.TblPro p ON p.ProID=v.ProID AND p.TenantId=@t AND ISNULL(p.isDeleted,0)=0
      WHERE v.IsSellableOnline=1 AND v.CommerceVariantID IN (SELECT CAST(value AS int) FROM STRING_SPLIT(@ids, ','))`);
    const variants = new Map((vr.recordset as Row[]).map((r) => [Number(r.CommerceVariantID), r]));
    for (const l of input.lines) if (!variants.has(l.variantId))
      throw new CommerceRuleError('PRODUCT_UNAVAILABLE', 'منتج في السلة مبقاش متاح', 409);

    const fee = input.fulfillmentType === 'DELIVERY' ? flatDeliveryFee() : 0;
    const totals = priceOrder(input.lines.map((l) => {
      const v = variants.get(l.variantId)!;
      return { variantId: l.variantId, qty: l.qty, unitPrice: Number(v.SPrice1), maxPerOrder: Number(v.MaxPerOrder) };
    }), fee);

    // Every reservation for a branch and SKU first takes the update lock on that shelf row, in one fixed
    // order (branch, then product), so a second checkout for the last unit waits here and then sees it
    // taken, and two multi-item carts cannot deadlock. No shelf row means nothing to sell there.
    const needs = input.lines.map((l) => ({ proId: Number(variants.get(l.variantId)!.ProID), qty: l.qty }));
    const branches = input.fulfillmentType === 'DELIVERY' ? allowedBranchIds : allowedBranchIds.filter((b) => b === input.branchId);
    const avail = new Map<string, number>();
    const pairs = branches.flatMap((b) => needs.map((n) => ({ b, p: n.proId })))
      .sort((x, y) => x.b - y.b || x.p - y.p);
    for (const { b, p } of pairs) {
      const lock = await new sql.Request(tx).input('b', sql.Int, b).input('p', sql.Int, p).query(`
        SELECT QtyOnHand FROM dbo.TblBranchInventory WITH (UPDLOCK, ROWLOCK) WHERE BranchID=@b AND ProID=@p`);
      if (!lock.recordset[0]) { avail.set(`${b}:${p}`, 0); continue; }
      const r = await new sql.Request(tx).input('b', sql.Int, b).input('p', sql.Int, p).query(`
        SELECT
          ISNULL((SELECT SUM(Qty) FROM dbo.TblCommerceStockHold WHERE BranchID=@b AND ProID=@p),0) AS Held,
          ISNULL((SELECT SUM(Qty) FROM dbo.TblCommerceReservation WHERE BranchID=@b AND ProID=@p
            AND Status=N'ACTIVE' AND (ExpiresAt IS NULL OR ExpiresAt>SYSUTCDATETIME())),0) AS Reserved`);
      const x = r.recordset[0] as Row;
      avail.set(`${b}:${p}`, availableQty({ onHand: Number(lock.recordset[0].QtyOnHand), held: Number(x.Held), reserved: Number(x.Reserved) }));
    }
    const branchId = chooseFulfillmentBranch({
      fulfillment: input.fulfillmentType, requestedBranchId: input.branchId, allowedBranchIds: branches,
      needs, available: (b, p) => avail.get(`${b}:${p}`) ?? 0,
    });
    if (branchId == null) throw new CommerceRuleError('OUT_OF_STOCK', 'الكمية المطلوبة مش متاحة دلوقتي', 409);
    const bookingId = input.fulfillmentType === 'PICKUP_WITH_BOOKING'
      ? await assertBookingFits(tx, input.bookingCode!, branchId, input.customerPhone) : null;

    const token = randomBytes(32).toString('base64url');
    const holdMin = reservationMinutes(input.paymentMethod);
    const status: OrderStatus = 'PLACED';
    const ins = await new sql.Request(tx)
      .input('t', sql.UniqueIdentifier, tenantId).input('num', sql.NVarChar(30), `P-${token.slice(0, 20)}`)
      .input('token', sql.Char(43), token).input('status', sql.NVarChar(30), status)
      .input('name', sql.NVarChar(120), input.customerName).input('phone', sql.NVarChar(20), input.customerPhone)
      .input('ft', sql.NVarChar(30), input.fulfillmentType).input('branch', sql.Int, branchId)
      .input('booking', sql.Int, bookingId)
      .input('city', sql.NVarChar(80), input.address?.city || null).input('area', sql.NVarChar(120), input.address?.area || null)
      .input('line', sql.NVarChar(400), input.address?.line || null).input('anotes', sql.NVarChar(400), input.address?.notes || null)
      .input('pm', sql.NVarChar(30), input.paymentMethod)
      .input('sub', sql.Decimal(12, 2), totals.subtotal).input('disc', sql.Decimal(12, 2), totals.discountTotal)
      .input('fee', sql.Decimal(12, 2), totals.shippingFee).input('grand', sql.Decimal(12, 2), totals.grandTotal)
      .input('note', sql.NVarChar(500), input.note).input('key', sql.NVarChar(80), input.idempotencyKey)
      .input('holdMin', sql.Int, holdMin)
      .query(`
        INSERT INTO dbo.TblCommerceOrder(TenantId,OrderNumber,PublicToken,Status,CustomerName,CustomerPhone,FulfillmentType,
          FulfillmentBranchID,BookingID,AddressCity,AddressArea,AddressLine,AddressNotes,PaymentMethod,Subtotal,DiscountTotal,
          ShippingFee,GrandTotal,CustomerNote,IdempotencyKey,ReservedUntil)
        OUTPUT INSERTED.CommerceOrderID, INSERTED.CreatedAt
        VALUES(@t,@num,@token,@status,@name,@phone,@ft,@branch,@booking,@city,@area,@line,@anotes,@pm,@sub,@disc,@fee,@grand,
          @note,@key,DATEADD(MINUTE,@holdMin,SYSUTCDATETIME()))`);
    const orderId = Number(ins.recordset[0].CommerceOrderID);
    const orderNumber = orderNumberFor(orderId, new Date(ins.recordset[0].CreatedAt as string));
    await new sql.Request(tx).input('id', sql.Int, orderId).input('num', sql.NVarChar(30), orderNumber)
      .query(`UPDATE dbo.TblCommerceOrder SET OrderNumber=@num WHERE CommerceOrderID=@id`);

    for (const l of totals.lines) {
      const v = variants.get(l.variantId)!;
      const lr = await new sql.Request(tx).input('o', sql.Int, orderId).input('v', sql.Int, l.variantId)
        .input('p', sql.Int, Number(v.ProID)).input('name', sql.NVarChar(250), String(v.NameAr).slice(0, 250))
        .input('qty', sql.Int, l.qty).input('price', sql.Decimal(12, 2), l.unitPrice)
        .input('disc', sql.Decimal(12, 2), l.discountValue).input('total', sql.Decimal(12, 2), l.lineTotal)
        .input('cost', sql.Decimal(12, 2), v.PPrice == null ? null : Number(v.PPrice))
        .query(`INSERT INTO dbo.TblCommerceOrderLine(CommerceOrderID,CommerceVariantID,ProID,NameAr,Qty,UnitPrice,DiscountValue,LineTotal,UnitCost)
          OUTPUT INSERTED.CommerceOrderLineID VALUES(@o,@v,@p,@name,@qty,@price,@disc,@total,@cost)`);
      await new sql.Request(tx).input('o', sql.Int, orderId).input('line', sql.Int, Number(lr.recordset[0].CommerceOrderLineID))
        .input('b', sql.Int, branchId).input('p', sql.Int, Number(v.ProID)).input('qty', sql.Decimal(10, 2), l.qty)
        .input('holdMin', sql.Int, holdMin)
        .query(`INSERT INTO dbo.TblCommerceReservation(CommerceOrderID,CommerceOrderLineID,BranchID,ProID,Qty,ExpiresAt)
          VALUES(@o,@line,@b,@p,@qty,DATEADD(MINUTE,@holdMin,SYSUTCDATETIME()))`);
    }
    await addEvent(tx, orderId, null, status, 'CUSTOMER', null, null);
    await tx.commit();
    return { orderId, orderNumber, token, status, grandTotal: totals.grandTotal, branchId, replay: false };
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    const n = (e as { number?: number })?.number;
    if (n === 2627 || n === 2601) {
      // Same idempotency key raced in: answer with the order that won.
      const again = await (await getPool()).request().input('t', sql.UniqueIdentifier, tenantId).input('k', sql.NVarChar(80), input.idempotencyKey)
        .query(`SELECT CommerceOrderID, OrderNumber, PublicToken, Status, GrandTotal FROM dbo.TblCommerceOrder WHERE TenantId=@t AND IdempotencyKey=@k`);
      const r = again.recordset[0] as Row | undefined;
      if (r) return { orderId: Number(r.CommerceOrderID), orderNumber: String(r.OrderNumber), token: String(r.PublicToken),
        status: String(r.Status), grandTotal: Number(r.GrandTotal), branchId: null, replay: true };
    }
    throw e;
  }
}

async function addEvent(tx: Tx, orderId: number, from: string | null, to: string, actor: 'CUSTOMER' | 'STAFF' | 'SYSTEM', userId: number | null, note: string | null) {
  await new sql.Request(tx).input('o', sql.Int, orderId).input('f', sql.NVarChar(30), from).input('to', sql.NVarChar(30), to)
    .input('a', sql.NVarChar(20), actor).input('u', sql.Int, userId).input('n', sql.NVarChar(500), note)
    .query(`INSERT INTO dbo.TblCommerceOrderEvent(CommerceOrderID,FromStatus,ToStatus,ActorType,UserID,Note) VALUES(@o,@f,@to,@a,@u,@n)`);
}

/**
 * Moves an order to its next status. Stock follows the status: confirming keeps the reservation
 * without expiry; handing over (pickup or shipping) takes the units off the shelf once, through the
 * cashier's single stock entry point; cancelling releases; a return puts the units back under
 * inspection (QUARANTINE), so they are not sold again before someone checks them.
 */
export async function transitionOrder(args: {
  tenantId: string; orderId: number; to: OrderStatus; actor: 'STAFF' | 'SYSTEM' | 'CUSTOMER'; userId: number | null; note: string | null;
}): Promise<{ from: OrderStatus; to: OrderStatus }> {
  if (!ORDER_STATUSES.includes(args.to)) throw new CommerceRuleError('STATUS_INVALID', 'حالة مش معروفة');
  const db = await getPool();
  const tx = new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
  try {
    const r = await new sql.Request(tx).input('t', sql.UniqueIdentifier, args.tenantId).input('id', sql.Int, args.orderId)
      .query(`SELECT Status, FulfillmentType, OrderNumber, PaymentMethod, SaleInvID FROM dbo.TblCommerceOrder WITH (UPDLOCK, ROWLOCK) WHERE CommerceOrderID=@id AND TenantId=@t`);
    const o = r.recordset[0] as Row | undefined;
    if (!o) throw new CommerceRuleError('ORDER_NOT_FOUND', 'الطلب مش موجود', 404);
    const from = String(o.Status) as OrderStatus;
    if (!canTransition(from, args.to, String(o.FulfillmentType) as FulfillmentType))
      throw new CommerceRuleError('TRANSITION_NOT_ALLOWED', 'مينفعش الطلب ينتقل للحالة دي', 409);
    // A pay-at-branch pickup is handed over by its POS invoice, so the money goes through the shift,
    // and that invoice is also where a refund happens.
    if (o.SaleInvID != null) throw new CommerceRuleError('ORDER_CLOSED_BY_INVOICE', 'الطلب ده اتقفل بفاتورة في الكاشير، المرتجع بيتعمل من الفاتورة', 409);
    if (args.to === 'PICKED_UP' && String(o.PaymentMethod) === 'PAY_AT_BRANCH')
      throw new CommerceRuleError('PICKUP_NEEDS_INVOICE', 'الطلب ده بيتدفع في الفرع، اقفله بفاتورة من شاشة البيع', 409);
    if (args.actor === 'CUSTOMER' && !(args.to === 'CANCELLED' && (from === 'PLACED' || from === 'PENDING_PAYMENT')))
      throw new CommerceRuleError('TRANSITION_NOT_ALLOWED', 'الطلب اتأكد، كلمنا عشان نلغيه', 409);

    if (args.to === 'CONFIRMED') {
      await new sql.Request(tx).input('id', sql.Int, args.orderId).query(`
        UPDATE dbo.TblCommerceReservation SET ExpiresAt=NULL WHERE CommerceOrderID=@id AND Status=N'ACTIVE';
        UPDATE dbo.TblCommerceOrder SET ReservedUntil=NULL WHERE CommerceOrderID=@id;`);
    }
    if (args.to === 'CANCELLED') {
      await new sql.Request(tx).input('id', sql.Int, args.orderId).input('s', sql.NVarChar(20), args.actor === 'SYSTEM' ? 'EXPIRED' : 'RELEASED')
        .query(`UPDATE dbo.TblCommerceReservation SET Status=@s, ClosedAt=SYSUTCDATETIME() WHERE CommerceOrderID=@id AND Status=N'ACTIVE'`);
    }
    if (HANDED_OVER_STATUSES.includes(args.to) && RESERVING_STATUSES.includes(from)) {
      const res = await new sql.Request(tx).input('id', sql.Int, args.orderId).query(`
        SELECT ReservationID, CommerceOrderLineID, BranchID, ProID, Qty FROM dbo.TblCommerceReservation WITH (UPDLOCK, ROWLOCK)
        WHERE CommerceOrderID=@id AND Status=N'ACTIVE'`);
      for (const x of res.recordset as Row[]) {
        const m = await applyInventoryMutation(tx, {
          branchId: Number(x.BranchID), proId: Number(x.ProID), quantityDelta: -Number(x.Qty),
          movementType: 'ONLINE_SALE', referenceType: 'COMMERCE_ORDER', referenceId: String(o.OrderNumber),
          referenceLineId: String(x.CommerceOrderLineID), userId: args.userId, reason: 'CUT STORE order handed over',
          idempotencyKey: `COMMERCE_OUT:${args.orderId}:${Number(x.CommerceOrderLineID)}`, allowNegativeOverride: true,
        });
        await new sql.Request(tx).input('rid', sql.Int, Number(x.ReservationID)).input('mid', sql.BigInt, m.movementId)
          .query(`UPDATE dbo.TblCommerceReservation SET Status=N'CONSUMED', ClosedAt=SYSUTCDATETIME(), MovementID=@mid WHERE ReservationID=@rid`);
      }
    }
    if (args.to === 'RETURNED') {
      const used = await new sql.Request(tx).input('id', sql.Int, args.orderId).query(`
        SELECT CommerceOrderLineID, BranchID, ProID, Qty FROM dbo.TblCommerceReservation WHERE CommerceOrderID=@id AND Status=N'CONSUMED'`);
      for (const x of used.recordset as Row[]) {
        await applyInventoryMutation(tx, {
          branchId: Number(x.BranchID), proId: Number(x.ProID), quantityDelta: Number(x.Qty),
          movementType: 'ONLINE_RETURN', referenceType: 'COMMERCE_ORDER', referenceId: String(o.OrderNumber),
          referenceLineId: String(x.CommerceOrderLineID), userId: args.userId, reason: 'CUT STORE return, under inspection',
          idempotencyKey: `COMMERCE_RETURN:${args.orderId}:${Number(x.CommerceOrderLineID)}`, allowNegativeOverride: true,
        });
        await new sql.Request(tx).input('b', sql.Int, Number(x.BranchID)).input('p', sql.Int, Number(x.ProID))
          .input('q', sql.Decimal(10, 2), Number(x.Qty)).input('u', sql.Int, args.userId).query(`
          MERGE dbo.TblCommerceStockHold WITH (HOLDLOCK) AS t
          USING (SELECT @b AS BranchID, @p AS ProID, N'QUARANTINE' AS Bucket) s
          ON t.BranchID=s.BranchID AND t.ProID=s.ProID AND t.Bucket=s.Bucket
          WHEN MATCHED THEN UPDATE SET Qty=t.Qty+@q, UpdatedBy=@u, UpdatedAt=SYSUTCDATETIME()
          WHEN NOT MATCHED THEN INSERT(BranchID,ProID,Bucket,Qty,UpdatedBy) VALUES(@b,@p,N'QUARANTINE',@q,@u);`);
      }
    }
    await new sql.Request(tx).input('id', sql.Int, args.orderId).input('to', sql.NVarChar(30), args.to)
      .query(`UPDATE dbo.TblCommerceOrder SET Status=@to, UpdatedAt=SYSUTCDATETIME() WHERE CommerceOrderID=@id`);
    await addEvent(tx, args.orderId, from, args.to, args.actor, args.userId, args.note);
    await tx.commit();
    return { from, to: args.to };
  } catch (e) {
    await tx.rollback().catch(() => undefined);
    throw e;
  }
}

/** Cancels unconfirmed orders whose hold ran out, so their stock goes back on sale. */
export async function expireStaleOrders(tenantId: string, limit = 50): Promise<number> {
  const db = await getPool();
  const r = await db.request().input('t', sql.UniqueIdentifier, tenantId).input('n', sql.Int, limit).query(`
    SELECT TOP (@n) CommerceOrderID FROM dbo.TblCommerceOrder
    WHERE TenantId=@t AND Status IN (N'PLACED',N'PENDING_PAYMENT') AND ReservedUntil IS NOT NULL AND ReservedUntil<SYSUTCDATETIME()
    ORDER BY ReservedUntil`);
  let done = 0;
  for (const row of r.recordset as Row[]) {
    try {
      await transitionOrder({ tenantId, orderId: Number(row.CommerceOrderID), to: 'CANCELLED', actor: 'SYSTEM', userId: null, note: 'Hold expired before confirmation' });
      done++;
    } catch { /* another session moved it first */ }
  }
  return done;
}

export type PublicOrderView = {
  orderNumber: string; status: string; fulfillmentType: string; branchId: number | null; paymentMethod: string;
  paymentStatus: string; subtotal: number; discountTotal: number; shippingFee: number; grandTotal: number; createdAt: string;
  lines: Array<{ nameAr: string; qty: number; unitPrice: number; lineTotal: number }>;
  history: Array<{ status: string; at: string }>;
};

/** What the customer sees through the unguessable order link. No phone, no address echoed back. */
export async function getOrderByToken(tenantId: string, token: string): Promise<PublicOrderView | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const db = await getPool();
  const r = await db.request().input('t', sql.UniqueIdentifier, tenantId).input('k', sql.Char(43), token).query(`
    SELECT CommerceOrderID, OrderNumber, Status, FulfillmentType, FulfillmentBranchID, PaymentMethod, PaymentStatus,
      Subtotal, DiscountTotal, ShippingFee, GrandTotal, CreatedAt
    FROM dbo.TblCommerceOrder WHERE TenantId=@t AND PublicToken=@k`);
  const o = r.recordset[0] as Row | undefined;
  if (!o) return null;
  const id = Number(o.CommerceOrderID);
  const [lines, ev] = await Promise.all([
    db.request().input('id', sql.Int, id).query(`SELECT NameAr, Qty, UnitPrice, LineTotal FROM dbo.TblCommerceOrderLine WHERE CommerceOrderID=@id ORDER BY CommerceOrderLineID`),
    db.request().input('id', sql.Int, id).query(`SELECT ToStatus, CreatedAt FROM dbo.TblCommerceOrderEvent WHERE CommerceOrderID=@id ORDER BY OrderEventID`),
  ]);
  return {
    orderNumber: String(o.OrderNumber), status: String(o.Status), fulfillmentType: String(o.FulfillmentType),
    branchId: o.FulfillmentBranchID == null ? null : Number(o.FulfillmentBranchID), paymentMethod: String(o.PaymentMethod),
    paymentStatus: String(o.PaymentStatus), subtotal: Number(o.Subtotal), discountTotal: Number(o.DiscountTotal),
    shippingFee: Number(o.ShippingFee), grandTotal: Number(o.GrandTotal), createdAt: new Date(o.CreatedAt as string).toISOString(),
    lines: (lines.recordset as Row[]).map((l) => ({ nameAr: String(l.NameAr), qty: Number(l.Qty), unitPrice: Number(l.UnitPrice), lineTotal: Number(l.LineTotal) })),
    history: (ev.recordset as Row[]).map((e) => ({ status: String(e.ToStatus), at: new Date(e.CreatedAt as string).toISOString() })),
  };
}

export async function getOrderIdByToken(tenantId: string, token: string): Promise<number | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const r = await (await getPool()).request().input('t', sql.UniqueIdentifier, tenantId).input('k', sql.Char(43), token)
    .query(`SELECT CommerceOrderID FROM dbo.TblCommerceOrder WHERE TenantId=@t AND PublicToken=@k`);
  return r.recordset[0] ? Number(r.recordset[0].CommerceOrderID) : null;
}
