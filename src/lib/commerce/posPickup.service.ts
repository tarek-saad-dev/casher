import 'server-only';
import type { ConnectionPool, Transaction } from 'mssql';
import { getPool, sql } from '@/lib/db';
import { CommerceRuleError, RESERVING_STATUSES, sqlIntList } from './model';
import { storedEgyptMobileVariants, toLocalEgyptMobile } from '@/lib/phone/egyptMobile';

/**
 * CUT STORE pickups paid at the branch are closed by a normal POS invoice, so the money goes
 * through the shift and the stock leaves the shelf once, by the POS sale movement. The order
 * then only records which invoice closed it; its reservations are consumed without a movement.
 */
type Row = Record<string, unknown>;
const req = (tx: Transaction) => new sql.Request(tx as unknown as ConnectionPool);
const SALE_INV_TYPE = 'مبيعات';

export function parseCommerceOrderId(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new CommerceRuleError('ORDER_INVALID', 'رقم طلب المتجر غلط');
  return n;
}

async function storeSchemaReady(tx: Transaction): Promise<boolean> {
  const r = await req(tx).query(`SELECT CASE WHEN OBJECT_ID(N'dbo.TblCommerceOrder', N'U') IS NULL THEN 0 ELSE 1 END AS Ready`);
  return Number(r.recordset?.[0]?.Ready) === 1;
}

/** Orders waiting at a branch for the customer to come and pay, for the POS to load. */
export async function listPickupOrdersForPos(tenantId: string, branchId: number, q: string | null) {
  const db = await getPool();
  const ready = await db.request().query(`SELECT CASE WHEN OBJECT_ID(N'dbo.TblCommerceOrder', N'U') IS NULL THEN 0 ELSE 1 END AS Ready`);
  if (Number(ready.recordset[0]?.Ready) !== 1) return [];
  const term = (q ?? '').trim().slice(0, 40);
  const digits = term.replace(/\D/g, '');
  const r = await db.request().input('t', sql.UniqueIdentifier, tenantId).input('b', sql.Int, branchId)
    .input('num', sql.NVarChar(40), term.toUpperCase()).input('phone', sql.NVarChar(20), digits.length >= 4 ? `%${digits.slice(-8)}` : null).query(`
    SELECT TOP 20 o.CommerceOrderID, o.OrderNumber, o.Status, o.CustomerName, o.CustomerPhone, o.FulfillmentType, o.GrandTotal, o.ClientID,
      bk.BookingCode, CONVERT(char(10), bk.BookingDate, 23) AS BookingDate, o.CreatedAt
    FROM dbo.TblCommerceOrder o LEFT JOIN dbo.Bookings bk ON bk.BookingID=o.BookingID
    WHERE o.TenantId=@t AND o.FulfillmentBranchID=@b AND o.PaymentMethod=N'PAY_AT_BRANCH' AND o.SaleInvID IS NULL
      AND o.Status IN (N'PLACED',N'CONFIRMED',N'PREPARING',N'READY_FOR_PICKUP')
      AND (@num=N'' OR o.OrderNumber=@num OR (@phone IS NOT NULL AND o.CustomerPhone LIKE @phone))
    ORDER BY CASE o.Status WHEN N'READY_FOR_PICKUP' THEN 0 ELSE 1 END, o.CreatedAt DESC`);
  const orders = r.recordset as Row[];
  if (!orders.length) return [];
  const lines = await db.request().query(`
    SELECT l.CommerceOrderID, l.ProID, l.NameAr, l.Qty, l.UnitPrice, l.LineTotal, v.SizeLabelAr
    FROM dbo.TblCommerceOrderLine l JOIN dbo.TblCommerceVariant v ON v.CommerceVariantID=l.CommerceVariantID
    WHERE l.CommerceOrderID IN (${sqlIntList(orders.map((o) => Number(o.CommerceOrderID)))}) ORDER BY l.CommerceOrderLineID`);
  const owners = await clientsForPhones(db, tenantId, orders.filter((o) => o.ClientID == null).map((o) => String(o.CustomerPhone)));
  const byOrder = new Map<number, Row[]>();
  for (const l of lines.recordset as Row[]) byOrder.set(Number(l.CommerceOrderID), [...(byOrder.get(Number(l.CommerceOrderID)) ?? []), l]);
  return orders.map((o) => ({
    orderId: Number(o.CommerceOrderID), orderNumber: String(o.OrderNumber), status: String(o.Status), customerName: String(o.CustomerName),
    customerPhone: String(o.CustomerPhone), clientId: o.ClientID == null ? owners.get(toLocalEgyptMobile(o.CustomerPhone) ?? '') ?? null : Number(o.ClientID), fulfillmentType: String(o.FulfillmentType),
    grandTotal: Number(o.GrandTotal), bookingCode: (o.BookingCode as string | null) ?? null, bookingDate: (o.BookingDate as string | null) ?? null,
    lines: (byOrder.get(Number(o.CommerceOrderID)) ?? []).map((l) => ({
      proId: Number(l.ProID), name: String(l.NameAr), sizeLabel: (l.SizeLabelAr as string | null) ?? null, qty: Number(l.Qty),
      unitPrice: Number(l.UnitPrice), lineTotal: Number(l.LineTotal),
    })),
  }));
}

/**
 * The customer profile behind an order's phone, so the POS can put the order on that customer's
 * invoice and CUT CLUB coins are earned by the usual sale rule. Only a phone on exactly one
 * profile counts; anything else stays a walk-in and the cashier can still pick the customer.
 */
export async function clientsForPhones(db: ConnectionPool, tenantId: string, phones: string[]): Promise<Map<string, number>> {
  const locals = [...new Set(phones.map((p) => toLocalEgyptMobile(p)).filter((p): p is string => !!p))].slice(0, 20);
  const out = new Map<string, number>();
  if (!locals.length) return out;
  const r = db.request().input('t', sql.UniqueIdentifier, tenantId);
  const names: string[] = [];
  const spellingOf: string[] = [];
  locals.forEach((local) => storedEgyptMobileVariants(local).forEach((v) => {
    const k = `m${names.length}`; r.input(k, sql.NVarChar(30), v); names.push(`@${k}`); spellingOf.push(local);
  }));
  const rows = (await r.query(`SELECT ClientID, Mobile FROM dbo.TblClient WHERE TenantId=@t AND Mobile IN (${names.join(',')})`)).recordset as Row[];
  const found = new Map<string, Set<number>>();
  for (const row of rows) {
    const local = toLocalEgyptMobile(row.Mobile);
    if (!local) continue;
    found.set(local, (found.get(local) ?? new Set()).add(Number(row.ClientID)));
  }
  for (const [local, ids] of found) if (ids.size === 1) out.set(local, [...ids][0]);
  return out;
}

export type CommerceSaleInput = Readonly<{
  tenantId: string; branchId: number; invId: number; invType: string; userId: number | null; orderId: number | null;
  items: readonly { proId: number; qty: number }[];
}>;

/**
 * Inside the sale transaction, after the POS stock decrement: the order must be this tenant's
 * pay-at-branch pickup at this branch, still open and not closed by another invoice, and every
 * order line must be on the invoice in full. Anything else throws and the whole sale rolls back.
 */
export async function applyCommerceOrderOnNewSale(tx: Transaction, input: CommerceSaleInput): Promise<boolean> {
  if (input.orderId == null) return false;
  if (input.invType !== SALE_INV_TYPE) throw new CommerceRuleError('ORDER_INVOICE_TYPE', 'طلب المتجر بيتقفل بفاتورة مبيعات بس');
  if (!(await storeSchemaReady(tx))) throw new CommerceRuleError('STORE_NOT_READY', 'جداول المتجر مش موجودة');
  const o = (await req(tx).input('t', sql.UniqueIdentifier, input.tenantId).input('id', sql.Int, input.orderId).query(`
    SELECT CommerceOrderID, OrderNumber, Status, FulfillmentType, FulfillmentBranchID, PaymentMethod, SaleInvID
    FROM dbo.TblCommerceOrder WITH (UPDLOCK, ROWLOCK) WHERE CommerceOrderID=@id AND TenantId=@t`)).recordset[0] as Row | undefined;
  if (!o) throw new CommerceRuleError('ORDER_NOT_FOUND', 'طلب المتجر مش موجود', 404);
  if (o.SaleInvID != null) throw new CommerceRuleError('ORDER_ALREADY_INVOICED', 'الطلب ده اتعمله فاتورة قبل كده', 409);
  if (String(o.PaymentMethod) !== 'PAY_AT_BRANCH' || String(o.FulfillmentType) === 'DELIVERY')
    throw new CommerceRuleError('ORDER_NOT_PAY_AT_BRANCH', 'الطلب ده مش استلام ودفع في الفرع', 409);
  if (Number(o.FulfillmentBranchID) !== input.branchId) throw new CommerceRuleError('ORDER_OTHER_BRANCH', 'الطلب ده متجهز في فرع تاني', 409);
  const status = String(o.Status);
  if (status === 'PENDING_PAYMENT' || !RESERVING_STATUSES.includes(status as never))
    throw new CommerceRuleError('ORDER_NOT_OPEN', 'الطلب ده مش مستني استلام', 409);

  const lines = (await req(tx).input('id', sql.Int, input.orderId)
    .query(`SELECT ProID, SUM(Qty) AS Qty, MAX(NameAr) AS NameAr FROM dbo.TblCommerceOrderLine WHERE CommerceOrderID=@id GROUP BY ProID`)).recordset as Row[];
  const onInvoice = new Map<number, number>();
  for (const it of input.items) onInvoice.set(it.proId, (onInvoice.get(it.proId) ?? 0) + (Number(it.qty) > 0 ? Number(it.qty) : 1));
  for (const l of lines) {
    if ((onInvoice.get(Number(l.ProID)) ?? 0) < Number(l.Qty))
      throw new CommerceRuleError('ORDER_LINES_MISSING', `الفاتورة لازم يكون فيها ${Number(l.Qty)} من ${String(l.NameAr)}`, 409);
  }

  await req(tx).input('id', sql.Int, input.orderId).input('inv', sql.Int, input.invId).input('it', sql.NVarChar(20), input.invType)
    .input('u', sql.Int, input.userId).input('from', sql.NVarChar(30), status).input('note', sql.NVarChar(500), `فاتورة ${input.invId}`).query(`
    UPDATE dbo.TblCommerceReservation SET Status=N'CONSUMED', ClosedAt=SYSUTCDATETIME(), MovementID=NULL
    WHERE CommerceOrderID=@id AND Status=N'ACTIVE';
    UPDATE dbo.TblCommerceOrder SET Status=N'PICKED_UP', PaymentStatus=N'PAID', SaleInvID=@inv, SaleInvType=@it,
      ReservedUntil=NULL, UpdatedAt=SYSUTCDATETIME() WHERE CommerceOrderID=@id;
    INSERT dbo.TblCommerceOrderEvent(CommerceOrderID,FromStatus,ToStatus,ActorType,UserID,Note) VALUES(@id,@from,N'PICKED_UP',N'STAFF',@u,@note);`);
  return true;
}

/** An invoice that closed a store order keeps its products as they are; delete it instead. */
export async function assertCommerceInvoiceNotEdited(tx: Transaction, tenantId: string, invId: number): Promise<void> {
  if (!(await storeSchemaReady(tx))) return;
  const r = await req(tx).input('t', sql.UniqueIdentifier, tenantId).input('inv', sql.Int, invId)
    .query(`SELECT TOP 1 OrderNumber FROM dbo.TblCommerceOrder WITH (UPDLOCK, HOLDLOCK) WHERE TenantId=@t AND SaleInvID=@inv AND SaleInvType=N'مبيعات'`);
  if (r.recordset.length)
    throw new CommerceRuleError('ORDER_INVOICE_LOCKED', `الفاتورة دي قفلت طلب المتجر ${String(r.recordset[0].OrderNumber)}، فمينفعش تتعدل. امسحها واعمل فاتورة جديدة`, 409);
}

/**
 * Before the invoice is deleted (its stock goes back to the shelf through the POS reversal):
 * the order is open again, waiting at the branch, with its units held for it.
 */
export async function reopenCommerceOrderBeforeSaleDeletion(tx: Transaction, tenantId: string, invId: number): Promise<void> {
  if (!(await storeSchemaReady(tx))) return;
  const r = await req(tx).input('t', sql.UniqueIdentifier, tenantId).input('inv', sql.Int, invId)
    .query(`SELECT CommerceOrderID, Status FROM dbo.TblCommerceOrder WITH (UPDLOCK, HOLDLOCK) WHERE TenantId=@t AND SaleInvID=@inv AND SaleInvType=N'مبيعات'`);
  for (const o of r.recordset as Row[]) {
    if (String(o.Status) !== 'PICKED_UP') throw new CommerceRuleError('ORDER_INVOICE_LOCKED', 'طلب المتجر بتاع الفاتورة دي اتغيّر بعدها، راجع الإدارة', 409);
    await req(tx).input('id', sql.Int, Number(o.CommerceOrderID)).input('note', sql.NVarChar(500), `الفاتورة ${invId} اتمسحت`).query(`
      UPDATE dbo.TblCommerceReservation SET Status=N'ACTIVE', ClosedAt=NULL, ExpiresAt=NULL
      WHERE CommerceOrderID=@id AND Status=N'CONSUMED' AND MovementID IS NULL;
      UPDATE dbo.TblCommerceOrder SET Status=N'READY_FOR_PICKUP', PaymentStatus=N'UNPAID', SaleInvID=NULL, SaleInvType=NULL,
        UpdatedAt=SYSUTCDATETIME() WHERE CommerceOrderID=@id;
      INSERT dbo.TblCommerceOrderEvent(CommerceOrderID,FromStatus,ToStatus,ActorType,Note) VALUES(@id,N'PICKED_UP',N'READY_FOR_PICKUP',N'SYSTEM',@note);`);
  }
}
