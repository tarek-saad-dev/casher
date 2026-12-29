import 'server-only';
import { getPool, sql } from '@/lib/db';
import { getCutClubSession } from '@/lib/cut-club/memberOtp';
import { CutPassError } from './model';
import { cutPassEnabled, cutPassSchemaReady } from './sql';
import { shapeOffers, shapeOwned, type MemberOwnedPass, type MemberPassOffer, type OfferRow, type OwnedRow } from './memberModel';

/**
 * CUT PASS inside CUT CLUB (owner 2026-12-29: "بيتم شراءهم وعرضهم وكل حاجه في cut club"). The member sees
 * the cards on offer and their own cards, and asks for a card to pay for at the branch. Identity comes only
 * from the CUT CLUB session; the request closes on the POS invoice that issues the card.
 */

export type MemberPassView = {
  enabled: boolean;
  /** false when the member's account isn't linked to a salon profile yet: they can look but not ask. */
  canRequest: boolean;
  offers: MemberPassOffer[];
  mine: MemberOwnedPass[];
};

/** Most open requests one member can hold at a time. */
const MAX_OPEN_REQUESTS = 3;

export async function passRequestsReady(db: Awaited<ReturnType<typeof getPool>>): Promise<boolean> {
  const r = await db.request().query(`SELECT CASE WHEN OBJECT_ID(N'dbo.TblClientPassRequest',N'U') IS NULL THEN 0 ELSE 1 END AS Ready`);
  return Number(r?.recordset?.[0]?.Ready) === 1;
}

export async function loadMemberPasses(sessionToken: unknown): Promise<MemberPassView | 'SESSION_REQUIRED'> {
  const session = await getCutClubSession(sessionToken);
  if (!session) return 'SESSION_REQUIRED';
  const off: MemberPassView = { enabled: false, canRequest: false, offers: [], mine: [] };
  if (!cutPassEnabled()) return off;
  const db = await getPool();
  if (!(await cutPassSchemaReady(db))) return off;
  const requestsReady = await passRequestsReady(db);
  const clientId = session.linkStatus === 'ACTIVE' && session.legacyClientId ? Number(session.legacyClientId) : null;
  const offers = await db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('c', sql.Int, clientId).query<OfferRow>(`
    SELECT pp.PassProductID, pp.NameAr, pp.NameEn, pp.ValidityDays, b.BranchName, ISNULL(sp.SPrice1, 0) AS Price,
      ISNULL(NULLIF(ip.ProNameAr, N''), ip.ProName) AS ItemName, i.Qty, i.IsBonus, ISNULL(ip.SPrice1, 0) AS ListPrice,
      ${requestsReady ? `(SELECT TOP 1 r.PassRequestID FROM dbo.TblClientPassRequest r
        WHERE r.TenantId = pp.TenantId AND r.ClientID = @c AND r.PassProductID = pp.PassProductID AND r.Status = N'REQUESTED')` : 'CAST(NULL AS INT)'} AS RequestID
    FROM dbo.TblPassProduct pp
    INNER JOIN dbo.TblPro sp ON sp.ProID = pp.SaleProID AND sp.TenantId = pp.TenantId AND ISNULL(sp.isDeleted, 0) = 0
    LEFT JOIN dbo.TblBranch b ON b.BranchID = pp.BranchID
    LEFT JOIN dbo.TblPassProductItem i ON i.PassProductID = pp.PassProductID
    LEFT JOIN dbo.TblPro ip ON ip.ProID = i.ProID AND ip.TenantId = pp.TenantId
    WHERE pp.TenantId = @t AND pp.Status = N'ACTIVE'
    ORDER BY ISNULL(sp.SPrice1, 0), pp.PassProductID, i.IsBonus, i.ProID`);
  let mine: MemberOwnedPass[] = [];
  if (clientId) {
    // Cards still running, and the ones that ended in the last 90 days so the member sees what happened.
    const owned = await db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('c', sql.Int, clientId).query<OwnedRow>(`
      SELECT p.ClientPassID, p.NameAr, p.Status, p.ExpiresAtUtc, p.PurchasedAtUtc, u.ProID, u.IsBonus, u.Status AS UnitStatus,
        ISNULL(NULLIF(pr.ProNameAr, N''), pr.ProName) AS UnitName
      FROM dbo.TblClientPass p
      INNER JOIN dbo.TblClientPassUnit u ON u.ClientPassID = p.ClientPassID
      LEFT JOIN dbo.TblPro pr ON pr.ProID = u.ProID AND pr.TenantId = p.TenantId
      WHERE p.TenantId = @t AND p.ClientID = @c AND p.Status <> N'CANCELLED'
        AND (p.Status = N'ACTIVE' OR p.ExpiresAtUtc > DATEADD(DAY, -90, SYSUTCDATETIME()))
      ORDER BY CASE WHEN p.Status = N'ACTIVE' AND p.ExpiresAtUtc > SYSUTCDATETIME() THEN 0 ELSE 1 END, p.ExpiresAtUtc, p.ClientPassID, u.IsBonus, u.UnitID`);
    mine = shapeOwned(owned.recordset);
  }
  return { enabled: true, canRequest: !!clientId && requestsReady, offers: shapeOffers(offers.recordset), mine };
}

async function linkedSession(sessionToken: unknown) {
  const session = await getCutClubSession(sessionToken);
  if (!session) return null;
  if (!cutPassEnabled()) throw new CutPassError('CUT_PASS_DISABLED', 'CUT PASS مقفول دلوقتي', 404);
  if (session.linkStatus !== 'ACTIVE' || !session.legacyClientId)
    throw new CutPassError('PROFILE_REQUIRED', 'محتاجين نربط حسابك بملفك في الصالون الأول', 409);
  const db = await getPool();
  if (!(await passRequestsReady(db))) throw new CutPassError('CUT_PASS_NOT_READY', 'طلب الكارت من CUT CLUB لسه مش متاح', 409);
  return { session, db, clientId: Number(session.legacyClientId) };
}

/** «اطلبه وادفعه في الفرع»: one open request per card, a few at most. Asking twice returns the same request. */
export async function requestPass(sessionToken: unknown, passProductId: number): Promise<{ requestId: number; created: boolean } | 'SESSION_REQUIRED'> {
  const ctx = await linkedSession(sessionToken);
  if (!ctx) return 'SESSION_REQUIRED';
  const { session, db, clientId } = ctx;
  const p = await db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('p', sql.Int, passProductId).query(`
    SELECT pp.PassProductID FROM dbo.TblPassProduct pp
    INNER JOIN dbo.TblPro sp ON sp.ProID = pp.SaleProID AND sp.TenantId = pp.TenantId AND ISNULL(sp.isDeleted, 0) = 0
    WHERE pp.TenantId = @t AND pp.PassProductID = @p AND pp.Status = N'ACTIVE'`);
  if (!p.recordset.length) throw new CutPassError('PASS_NOT_FOUND', 'الكارت ده مش متاح دلوقتي', 404);
  const find = () => db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('c', sql.Int, clientId).input('p', sql.Int, passProductId)
    .query(`SELECT PassRequestID FROM dbo.TblClientPassRequest WHERE TenantId=@t AND ClientID=@c AND PassProductID=@p AND Status=N'REQUESTED'`);
  const existing = (await find()).recordset[0] as { PassRequestID: number } | undefined;
  if (existing) return { requestId: Number(existing.PassRequestID), created: false };
  const open = await db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('c', sql.Int, clientId)
    .query(`SELECT COUNT(*) AS N FROM dbo.TblClientPassRequest WHERE TenantId=@t AND ClientID=@c AND Status=N'REQUESTED'`);
  if (Number(open.recordset[0]?.N) >= MAX_OPEN_REQUESTS) throw new CutPassError('TOO_MANY_REQUESTS', 'عندك كروت مطلوبة كتير، ادفع واحد الأول أو الغيه', 409);
  try {
    const r = await db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('c', sql.Int, clientId).input('p', sql.Int, passProductId)
      .query(`INSERT INTO dbo.TblClientPassRequest(TenantId,ClientID,PassProductID) OUTPUT INSERTED.PassRequestID VALUES(@t,@c,@p)`);
    return { requestId: Number((r.recordset[0] as { PassRequestID: number }).PassRequestID), created: true };
  } catch (e) {
    const n = (e as { number?: number })?.number;
    if (n === 2601 || n === 2627) { const again = (await find()).recordset[0] as { PassRequestID: number } | undefined; if (again) return { requestId: Number(again.PassRequestID), created: false }; }
    throw e;
  }
}

/** The member takes back a request they haven't paid for. Only their own open request. */
export async function cancelPassRequest(sessionToken: unknown, requestId: number): Promise<{ cancelled: boolean } | 'SESSION_REQUIRED'> {
  const ctx = await linkedSession(sessionToken);
  if (!ctx) return 'SESSION_REQUIRED';
  const { session, db, clientId } = ctx;
  const r = await db.request().input('t', sql.UniqueIdentifier, session.tenantId).input('c', sql.Int, clientId).input('id', sql.Int, requestId).query(`
    UPDATE dbo.TblClientPassRequest SET Status=N'CANCELLED', CancelledBy=N'MEMBER', UpdatedAt=SYSUTCDATETIME()
    OUTPUT INSERTED.PassRequestID
    WHERE TenantId=@t AND ClientID=@c AND PassRequestID=@id AND Status=N'REQUESTED'`);
  return { cancelled: r.recordset.length > 0 };
}
