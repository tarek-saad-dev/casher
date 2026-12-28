import "server-only";
import { getPool, sql } from "@/lib/db";
import type { BookingOfferInput } from "./bookingOfferAdmin";
import { bookingOfferEventsEnabled, invalidateBookingOfferCache } from "./sources/bookingOfferSql";

export async function readBookingOffersAdmin(tenantId: string) {
  const db = await getPool();
  const events = bookingOfferEventsEnabled();
  const [offers, services, branches] = await Promise.all([
    db.request().input("t", sql.UniqueIdentifier, tenantId).query(`
      SELECT o.OfferID AS id, o.TitleAr AS titleAr, o.TitleEn AS titleEn, o.Kind AS kind, o.TargetProID AS targetProId,
             COALESCE(NULLIF(p.ProNameAr, N''), p.ProName) AS targetNameAr, p.SPrice1 AS targetPrice,
             o.PercentOff AS percentOff, o.FixedPrice AS fixedPrice, o.GiftProID AS giftProId,
             COALESCE(NULLIF(g.ProNameAr, N''), g.ProName) AS giftNameAr,
             o.Audience AS audience, o.BranchID AS branchId,
             CONVERT(char(10), o.StartsOn, 23) AS startsOn, CONVERT(char(10), o.EndsOn, 23) AS endsOn, o.Status AS status,
             (SELECT COUNT(*) FROM dbo.BookingOfferRedemption r WHERE r.OfferID = o.OfferID AND r.Status = N'APPLIED') AS uses,
             (SELECT ISNULL(SUM(r.DiscountAmount), 0) FROM dbo.BookingOfferRedemption r WHERE r.OfferID = o.OfferID AND r.Status = N'APPLIED') AS givenAmount
             ${events ? ", o.DaysMask AS daysMask, o.StartMinute AS startMinute, o.EndMinute AS endMinute" : ""}
      FROM dbo.BookingOffer o
      LEFT JOIN dbo.TblPro p ON p.ProID = o.TargetProID AND p.TenantId = o.TenantId
      LEFT JOIN dbo.TblPro g ON g.ProID = o.GiftProID AND g.TenantId = o.TenantId
      WHERE o.TenantId = @t
      ORDER BY CASE o.Status WHEN N'ACTIVE' THEN 0 WHEN N'DRAFT' THEN 1 WHEN N'PAUSED' THEN 2 ELSE 3 END, o.EndsOn DESC, o.OfferID DESC`),
    db.request().input("t", sql.UniqueIdentifier, tenantId).query(`
      SELECT ProID AS id, COALESCE(NULLIF(ProNameAr, N''), ProName) AS nameAr, SPrice1 AS price
      FROM dbo.TblPro WHERE TenantId = @t AND ISNULL(SPrice1, 0) >= 0
      ORDER BY COALESCE(NULLIF(ProNameAr, N''), ProName)`),
    db.request().input("t", sql.UniqueIdentifier, tenantId).query(`
      SELECT DISTINCT b.BranchID AS id, b.BranchName AS name FROM dbo.TblBranch b
      JOIN dbo.Location l ON l.LegacyBranchId = b.BranchID AND l.TenantId = @t AND l.Status = N'active'
      WHERE b.IsActive = 1 ORDER BY b.BranchID`).catch(() => ({ recordset: [] })),
  ]);
  return { offers: offers.recordset, services: services.recordset, branches: branches.recordset, eventsEnabled: events };
}

async function serviceBelongs(tenantId: string, proId: number): Promise<boolean> {
  const db = await getPool();
  const r = await db.request().input("t", sql.UniqueIdentifier, tenantId).input("p", sql.Int, proId)
    .query(`SELECT COUNT(*) AS n FROM dbo.TblPro WHERE TenantId = @t AND ProID = @p`);
  return Number(r.recordset[0]?.n) === 1;
}

export async function saveBookingOffer(tenantId: string, userId: number, v: BookingOfferInput, offerId?: number) {
  const events = bookingOfferEventsEnabled();
  const isEvent = v.targetProId == null || v.daysMask != null || v.startMinute != null || v.endMinute != null;
  if (isEvent && !events) return { ok: false as const, status: 400, error: "إيفنتات الخصم لسه مش متشغّلة" };
  if (v.targetProId != null && !(await serviceBelongs(tenantId, v.targetProId))) return { ok: false as const, status: 400, error: "الخدمة مش موجودة" };
  if (v.giftProId && !(await serviceBelongs(tenantId, v.giftProId))) return { ok: false as const, status: 400, error: "خدمة الهدية مش موجودة" };
  const db = await getPool();
  const req = db.request()
    .input("t", sql.UniqueIdentifier, tenantId)
    .input("titleAr", sql.NVarChar(80), v.titleAr)
    .input("titleEn", sql.NVarChar(80), v.titleEn)
    .input("kind", sql.NVarChar(16), v.kind)
    .input("target", sql.Int, v.targetProId)
    .input("pct", sql.TinyInt, v.percentOff)
    .input("fixed", sql.Decimal(10, 2), v.fixedPrice)
    .input("gift", sql.Int, v.giftProId)
    .input("aud", sql.NVarChar(12), v.audience)
    .input("branch", sql.Int, v.branchId)
    .input("starts", sql.Date, v.startsOn)
    .input("ends", sql.Date, v.endsOn)
    .input("status", sql.NVarChar(10), v.status)
    .input("user", sql.Int, userId)
    .input("days", sql.TinyInt, v.daysMask)
    .input("smin", sql.SmallInt, v.startMinute)
    .input("emin", sql.SmallInt, v.endMinute);
  let id = offerId ?? 0;
  if (offerId) {
    const r = await req.input("id", sql.Int, offerId).query(`
      UPDATE dbo.BookingOffer SET TitleAr=@titleAr, TitleEn=@titleEn, Kind=@kind, TargetProID=@target, PercentOff=@pct,
        FixedPrice=@fixed, GiftProID=@gift, Audience=@aud, BranchID=@branch, StartsOn=@starts, EndsOn=@ends, Status=@status,
        ${events ? "DaysMask=@days, StartMinute=@smin, EndMinute=@emin," : ""}
        UpdatedByUserID=@user, UpdatedAtUtc=SYSUTCDATETIME()
      WHERE OfferID=@id AND TenantId=@t;
      SELECT @@ROWCOUNT AS n;`);
    if (Number(r.recordset[0]?.n) !== 1) return { ok: false as const, status: 404, error: "العرض مش موجود" };
  } else {
    const r = await req.query(`
      INSERT dbo.BookingOffer (TenantId, TitleAr, TitleEn, Kind, TargetProID, PercentOff, FixedPrice, GiftProID, Audience, BranchID,
        StartsOn, EndsOn, Status, CreatedByUserID, UpdatedByUserID${events ? ", DaysMask, StartMinute, EndMinute" : ""})
      OUTPUT INSERTED.OfferID AS id
      VALUES (@t, @titleAr, @titleEn, @kind, @target, @pct, @fixed, @gift, @aud, @branch, @starts, @ends, @status, @user, @user${events ? ", @days, @smin, @emin" : ""});`);
    id = Number(r.recordset[0]?.id);
  }
  invalidateBookingOfferCache();
  return { ok: true as const, id };
}
