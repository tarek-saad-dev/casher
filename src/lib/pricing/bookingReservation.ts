import "server-only";
import { getPool, sql } from "@/lib/db";
import { getCutClubSession } from "@/lib/cut-club/memberOtp";
import { quoteCart } from "./quote";
import { LIVE_HOLD_SQL } from "./sources/cutClubVoucher";
import { bookingDiscountSources } from "./bookingQuote";
import { BookingQuoteError } from "./bookingQuoteRequest";
import type { PricedCart, PricingLine } from "./types";

export type ReserveRequest = Readonly<{ bookingCode: string; excludedRefs: readonly string[] }>;

export function parseReserveRequest(body: unknown): ReserveRequest {
  if (!body || typeof body !== "object") throw new BookingQuoteError("INVALID_REQUEST", 400);
  const b = body as Record<string, unknown>;
  const code = typeof b.bookingCode === "string" ? b.bookingCode.trim().toUpperCase() : "";
  if (!/^[A-Z0-9-]{4,32}$/.test(code)) throw new BookingQuoteError("INVALID_BOOKING", 400);
  const excluded = Array.isArray(b.excludedRefs) ? b.excludedRefs : [];
  if (excluded.length > 20 || !excluded.every((x) => typeof x === "string" && x.length <= 80))
    throw new BookingQuoteError("INVALID_REQUEST", 400);
  return { bookingCode: code, excludedRefs: excluded as string[] };
}

type BookingRow = { BookingID: number; ClientID: number; BranchID: number | null; AbsoluteStartUtc: Date | null };

/**
 * Hold the customer's vouchers for their own booking, priced by the same engine
 * the quote used. Atomic: either every voucher in the quote is held for this
 * booking, or nothing changes and VOUCHER_TAKEN comes back. Booking create is
 * not touched; a failure here leaves a normal full-price booking.
 */
export async function reserveMemberBookingVouchers(sessionToken: unknown, req: ReserveRequest): Promise<PricedCart | null> {
  const member = await getCutClubSession(sessionToken);
  if (!member) return null;
  if (member.linkStatus !== "ACTIVE" || !member.legacyClientId) throw new BookingQuoteError("MEMBER_NOT_LINKED", 409);
  const clientId = member.legacyClientId;
  const db = await getPool();

  const bookingRes = await db.request()
    .input("code", sql.NVarChar(32), req.bookingCode)
    .input("clientId", sql.Int, clientId)
    .input("tenant", sql.UniqueIdentifier, member.tenantId)
    .query<BookingRow>(`
      SELECT TOP (2) b.BookingID, b.ClientID, b.BranchID, b.AbsoluteStartUtc
      FROM dbo.Bookings b
      INNER JOIN dbo.TblClient c ON c.ClientID = b.ClientID AND c.TenantId = @tenant
      WHERE b.BookingCode = @code AND b.ClientID = @clientId
        AND b.Status NOT IN ('cancelled','no_show','rescheduled','completed')
        AND b.ConvertedInvID IS NULL
    `);
  if (bookingRes.recordset.length !== 1) throw new BookingQuoteError("BOOKING_NOT_FOUND", 404);
  const booking = bookingRes.recordset[0];

  const linesRes = await db.request().input("bookingId", sql.Int, booking.BookingID).query<{
    BookingServiceID: number; ProID: number; Qty: number; Price: number;
  }>(`SELECT BookingServiceID, ProID, ISNULL(Qty,1) AS Qty, ISNULL(Price,0) AS Price
      FROM dbo.BookingServices WHERE BookingID = @bookingId ORDER BY BookingServiceID`);
  type LineRow = { BookingServiceID: number; ProID: number; Qty: number; Price: number };
  const lines: PricingLine[] = (linesRes.recordset as LineRow[]).map((r: LineRow) => ({
    lineId: String(r.BookingServiceID), proId: Number(r.ProID), qty: Math.max(1, Number(r.Qty) || 1),
    // BookingServices.Price is the catalog line total the booking was made at.
    listPrice: Math.round(Number(r.Price) / Math.max(1, Number(r.Qty) || 1)),
  }));
  if (lines.length === 0) throw new BookingQuoteError("BOOKING_NOT_FOUND", 404);
  // Package bookings carry the package price on one line and 0 on the rest; the
  // cashier prices those from the package, so no voucher is held for them yet.
  const isPackage = lines.some((l) => l.listPrice <= 0);

  const cart = await quoteCart(
    {
      tenantId: member.tenantId,
      branchId: booking.BranchID,
      at: booking.AbsoluteStartUtc instanceof Date ? booking.AbsoluteStartUtc : new Date(),
      clientId,
      bookingId: booking.BookingID,
      lines,
      excludedRefs: req.excludedRefs,
    },
    isPackage ? [] : bookingDiscountSources(),
  );

  const tx = new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    // Recheck the same signed session and lock booking lifecycle before voucher mutation.
    const currentMember=await getCutClubSession(sessionToken,tx);
    const locked=await new sql.Request(tx).input('bookingId',sql.Int,booking.BookingID).input('clientId',sql.Int,clientId).input('tenant',sql.UniqueIdentifier,member.tenantId).query(`SELECT b.BookingID FROM dbo.Bookings b WITH (UPDLOCK,HOLDLOCK) JOIN dbo.TblClient c WITH (HOLDLOCK) ON c.ClientID=b.ClientID AND c.TenantId=@tenant WHERE b.BookingID=@bookingId AND b.ClientID=@clientId AND b.Status NOT IN ('cancelled','no_show','rescheduled','completed') AND b.ConvertedInvID IS NULL AND b.ConvertedInvType IS NULL`);
    if(!currentMember || currentMember.linkStatus!=='ACTIVE' || currentMember.accountId!==member.accountId || currentMember.tenantId!==member.tenantId || currentMember.legacyClientId!==clientId || locked.recordset.length!==1){await tx.rollback();throw new BookingQuoteError('INVALID_BOOKING',409);}
    // Release what this booking held before (customer may have switched a voucher off).
    await new sql.Request(tx)
      .input("bookingId", sql.Int, booking.BookingID).input("clientId", sql.Int, clientId)
      .query(`UPDATE dbo.TblClientInventory SET UsedBookingID = NULL
              WHERE UsedBookingID = @bookingId AND ClientID = @clientId AND Status = 'ACTIVE'`);
    for (const r of cart.reservations) {
      const upd = await new sql.Request(tx)
        .input("inv", sql.Int, r.inventoryId).input("bookingId", sql.Int, booking.BookingID).input("clientId", sql.Int, clientId)
        .query(`UPDATE i SET UsedBookingID = @bookingId
                FROM dbo.TblClientInventory i
                WHERE i.InventoryID = @inv AND i.ClientID = @clientId AND i.Status = 'ACTIVE'
                  AND (i.UsedBookingID IS NULL OR NOT ${LIVE_HOLD_SQL})`);
      if ((upd.rowsAffected?.[0] ?? 0) !== 1) {
        await tx.rollback();
        throw new BookingQuoteError("VOUCHER_TAKEN", 409);
      }
    }
    await tx.commit();
  } catch (e) {
    if (e instanceof BookingQuoteError) throw e;
    try { await tx.rollback(); } catch { /* already rolled back */ }
    throw e;
  }
  return cart;
}

export type HeldBookingVoucher = Readonly<{
  inventoryId: number; itemType: "FREE_SERVICE" | "DISCOUNT_PERCENT"; value: number | null; serviceId: number; nameAr: string;
  /** Already marked used for this booking by an earlier load of the same booking at the POS (no invoice yet). */
  alreadyUsed: boolean;
}>;

/** Vouchers held for a booking, for the cashier to apply when the booking reaches the POS. */
export async function readHeldBookingVouchers(input: { bookingId: number; clientId: number; tenantId: string }): Promise<HeldBookingVoucher[]> {
  const db = await getPool();
  const res = await db.request()
    .input("bookingId", sql.Int, input.bookingId).input("clientId", sql.Int, input.clientId)
    .input("tenant", sql.UniqueIdentifier, input.tenantId)
    .query<{ InventoryID: number; ItemType: string; Value: number | null; ServiceID: number | null; NameAr: string | null; Status: string }>(`
      SELECT TOP (10) i.InventoryID, s.ItemType, s.Value, s.ServiceID, s.NameAr, i.Status
      FROM dbo.TblClientInventory i
      INNER JOIN dbo.TblClient c ON c.ClientID = i.ClientID AND c.TenantId = @tenant
      INNER JOIN dbo.TblLoyaltyStoreItem s ON s.ItemID = i.ItemID
      WHERE i.UsedBookingID = @bookingId AND i.ClientID = @clientId
        AND ((i.Status = 'ACTIVE' AND (i.ExpiresAt IS NULL OR i.ExpiresAt > GETDATE()))
          -- Loaded once at the POS but the sale was not saved: the cashier opened the booking again.
          OR (i.Status = 'USED' AND i.UsedInvID IS NULL AND i.UsedAt > DATEADD(DAY, -1, GETDATE())))
        AND s.ItemType IN ('FREE_SERVICE','DISCOUNT_PERCENT') AND s.ServiceID IS NOT NULL
      ORDER BY i.InventoryID`);
  type HeldRow = { InventoryID: number; ItemType: string; Value: number | null; ServiceID: number | null; NameAr: string | null; Status: string };
  return (res.recordset as HeldRow[])
    .map((r: HeldRow): HeldBookingVoucher => ({
      inventoryId: Number(r.InventoryID),
      itemType: r.ItemType as HeldBookingVoucher["itemType"],
      value: r.Value === null ? null : Number(r.Value),
      serviceId: Number(r.ServiceID),
      nameAr: String(r.NameAr || "قسيمة CUT CLUB").slice(0, 100),
      alreadyUsed: r.Status === "USED",
    }))
    .filter((v: HeldBookingVoucher) => v.itemType === "FREE_SERVICE" || (Number.isSafeInteger(v.value) && (v.value as number) >= 1 && (v.value as number) <= 99));
}
