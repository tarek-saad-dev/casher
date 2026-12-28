import "server-only";
import { getPool, sql } from "@/lib/db";
import { quoteCart } from "./quote";
import { bookingOfferDiscountSource, bookingOffersEnabled } from "./bookingOffers";
import { BOOKING_OFFER_SOURCE_ID } from "./sources/bookingOffer";
import type { PosBookingOffer } from "./posBookingOffers";

/**
 * Offers a booking earns at the cashier: priced by the same engine the customer
 * saw while booking, at the visit's date and branch. Each applied offer is
 * recorded once per booking (unique index), so loading the same booking twice
 * never counts twice.
 */
export async function bookingOffersForHandoff(input: {
  tenantId: string;
  bookingId: number;
  clientId: number | null;
  lines: readonly { ProID: number; SPrice: number; Qty: number }[];
  userId?: number | null;
}): Promise<PosBookingOffer[]> {
  if (!bookingOffersEnabled() || input.lines.length === 0) return [];
  const db = await getPool();
  const b = await db
    .request()
    .input("bookingId", sql.Int, input.bookingId)
    .query<{ BranchID: number | null; AbsoluteStartUtc: Date | null }>(
      `SELECT TOP (1) BranchID, AbsoluteStartUtc FROM dbo.Bookings WHERE BookingID = @bookingId`,
    );
  const row = b.recordset[0];
  if (!row) return [];
  const cart = await quoteCart(
    {
      tenantId: input.tenantId,
      branchId: row.BranchID ?? null,
      at: row.AbsoluteStartUtc instanceof Date ? row.AbsoluteStartUtc : new Date(),
      clientId: input.clientId,
      lines: input.lines.map((l, i) => ({
        lineId: String(i),
        proId: Number(l.ProID),
        qty: Math.max(1, Number(l.Qty) || 1),
        listPrice: Math.round(Number(l.SPrice) || 0),
      })),
    },
    [bookingOfferDiscountSource()],
  );
  const out: PosBookingOffer[] = [];
  for (const line of cart.lines) {
    if (line.gift) {
      const ref = line.lineId.replace(/^gift:/, "");
      const offerId = Number(ref.replace(/^booking-offer:/, ""));
      if (Number.isSafeInteger(offerId) && offerId > 0)
        out.push({ kind: "GIFT", offerId, proId: line.proId, nameAr: line.nameAr ?? "هدية", amount: line.listTotal, percent: 100 });
      continue;
    }
    for (const a of line.applied) {
      if (a.sourceId !== BOOKING_OFFER_SOURCE_ID || a.amount <= 0) continue;
      const offerId = Number(a.ref.replace(/^booking-offer:/, ""));
      if (!Number.isSafeInteger(offerId) || offerId <= 0) continue;
      out.push({ kind: "DISCOUNT", offerId, proId: line.proId, nameAr: a.labelAr, amount: a.amount, percent: a.percent ?? null });
    }
  }
  if (out.length) {
    // An all-services event discounts several lines: record one row per offer with the summed amount.
    const perOffer = new Map<number, PosBookingOffer>();
    for (const o of out) {
      const prev = perOffer.get(o.offerId);
      perOffer.set(o.offerId, prev ? { ...prev, amount: prev.amount + o.amount } : o);
    }
    if (!(await recordCurrentBookingOfferRedemptions(input,[...perOffer.values()]))) return [];
  }
  return out;
}

/** Lock the booking before recording any benefit, in the same order as cancellation. */
export async function recordCurrentBookingOfferRedemptions(input:{tenantId:string;bookingId:number;clientId:number|null;userId?:number|null},offers:readonly PosBookingOffer[]):Promise<boolean>{
  if(!offers.length)return true;
  const db=await getPool();const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const locked=await new sql.Request(tx).input('bookingId',sql.Int,input.bookingId).input('tenantId',sql.UniqueIdentifier,input.tenantId).input('clientId',sql.Int,input.clientId).query(`
      SELECT b.BookingID FROM dbo.Bookings b WITH (UPDLOCK,HOLDLOCK)
      WHERE b.BookingID=@bookingId
        AND (b.ClientID=@clientId OR (b.ClientID IS NULL AND @clientId IS NULL))
        AND b.Status NOT IN(N'cancelled',N'no_show',N'completed')
        AND b.ConvertedInvID IS NULL AND b.ConvertedInvType IS NULL
        AND EXISTS(SELECT 1 FROM dbo.Location l WITH (HOLDLOCK) WHERE l.LegacyBranchId=b.BranchID AND l.TenantId=@tenantId AND l.Status=N'active')
    `);
    if(locked.recordset.length!==1){await tx.rollback();return false;}
    for(const o of offers){
      await new sql.Request(tx)
        .input("tenantId",sql.UniqueIdentifier,input.tenantId).input("offerId",sql.Int,o.offerId)
        .input("bookingId",sql.Int,input.bookingId).input("clientId",sql.Int,input.clientId)
        .input("amount",sql.Decimal(10,2),o.amount).input("giftProId",sql.Int,o.kind==="GIFT"?o.proId:null)
        .input("userId",sql.Int,input.userId??null)
        .query(`
          IF NOT EXISTS(SELECT 1 FROM dbo.BookingOfferRedemption WITH (UPDLOCK,HOLDLOCK)
                        WHERE TenantId=@tenantId AND OfferID=@offerId AND BookingID=@bookingId)
            INSERT dbo.BookingOfferRedemption(TenantId,OfferID,BookingID,ClientID,DiscountAmount,GiftProID,CreatedByUserID)
            VALUES(@tenantId,@offerId,@bookingId,@clientId,@amount,@giftProId,@userId);
        `);
    }
    await tx.commit();return true;
  }catch(err){
    try{await tx.rollback();}catch{/* already rolled back */}
    console.error("[booking-offers] redemption",err instanceof Error?err.message:"error");
    return false;
  }
}
