import 'server-only';
import { getPool, sql } from '@/lib/db';

/**
 * CUT STORE report for the admin page (read only): online orders and money collected, by branch and
 * by product, and whether the salon link sells: products the barber used on a visit that the same
 * customer bought later, and tried products the customer bought after trying. "Bought" means a sale
 * invoice line for that product for that customer on or after the visit or try day, at any branch.
 * Days count from now; dates are stored in UTC.
 */
type Row = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0) || 0;
export const REPORT_DAYS = [7, 30, 90] as const;
export function parseReportDays(v: unknown): number {
  const d = Number(v);
  return (REPORT_DAYS as readonly number[]).includes(d) ? d : 30;
}

const DONE = `(N'PICKED_UP',N'DELIVERED')`;
const LOST = `(N'CANCELLED',N'RETURNED',N'DELIVERY_FAILED')`;

export async function storeReport(tenantId: string, days: number) {
  const db = await getPool();
  const ready = (await db.request().query(`SELECT CASE WHEN OBJECT_ID(N'dbo.TblCommerceOrder',N'U') IS NULL THEN 0 ELSE 1 END AS StoreReady,
    CASE WHEN OBJECT_ID(N'dbo.TblCommerceVisitProduct',N'U') IS NULL OR OBJECT_ID(N'dbo.TblCommerceTrialRequest',N'U') IS NULL THEN 0 ELSE 1 END AS SalonReady`)).recordset[0] as Row;
  const empty = { days, orders: { total: 0, done: 0, open: 0, lost: 0, revenue: 0, withCustomer: 0 }, branches: [] as Array<{ branchId: number | null; name: string; orders: number; revenue: number }>,
    topProducts: [] as Array<{ proId: number; name: string; qty: number; revenue: number }>, salon: null as null | { visits: number; visitProducts: number; boughtAfterVisit: number; trialsRequested: number; trialsTried: number; boughtAfterTry: number } };
  if (n(ready.StoreReady) !== 1) return empty;
  const req = () => db.request().input('t', sql.UniqueIdentifier, tenantId).input('days', sql.Int, days);
  const FROM = `DATEADD(DAY,-@days,SYSUTCDATETIME())`;
  const o = (await req().query(`SELECT COUNT(*) AS Total, SUM(CASE WHEN Status IN ${DONE} THEN 1 ELSE 0 END) AS Done,
      SUM(CASE WHEN Status IN ${LOST} THEN 1 ELSE 0 END) AS Lost, SUM(CASE WHEN Status IN ${DONE} THEN GrandTotal ELSE 0 END) AS Revenue
    FROM dbo.TblCommerceOrder WHERE TenantId=@t AND CreatedAt>=${FROM}`)).recordset[0] as Row;
  const withCustomer = (await req().query(`SELECT COUNT(*) AS N FROM dbo.TblCommerceOrder o
    JOIN dbo.TblinvServHead h ON h.invID=o.SaleInvID AND h.invType=o.SaleInvType
    WHERE o.TenantId=@t AND o.CreatedAt>=${FROM} AND o.Status IN ${DONE} AND h.ClientID IS NOT NULL`)).recordset[0] as Row;
  const branches = (await req().query(`SELECT o.FulfillmentBranchID AS BranchID, MAX(b.BranchName) AS BranchName, COUNT(*) AS Orders, SUM(o.GrandTotal) AS Revenue
    FROM dbo.TblCommerceOrder o LEFT JOIN dbo.TblBranch b ON b.BranchID=o.FulfillmentBranchID
    WHERE o.TenantId=@t AND o.CreatedAt>=${FROM} AND o.Status IN ${DONE}
    GROUP BY o.FulfillmentBranchID ORDER BY SUM(o.GrandTotal) DESC`)).recordset as Row[];
  const top = (await req().query(`SELECT TOP 10 l.ProID, MAX(l.NameAr) AS NameAr, SUM(l.Qty) AS Qty, SUM(l.LineTotal) AS Revenue
    FROM dbo.TblCommerceOrderLine l JOIN dbo.TblCommerceOrder o ON o.CommerceOrderID=l.CommerceOrderID
    WHERE o.TenantId=@t AND o.CreatedAt>=${FROM} AND o.Status IN ${DONE}
    GROUP BY l.ProID ORDER BY SUM(l.Qty) DESC, SUM(l.LineTotal) DESC`)).recordset as Row[];
  const total = n(o.Total), done = n(o.Done), lost = n(o.Lost);
  const out = {
    ...empty,
    orders: { total, done, open: Math.max(0, total - done - lost), lost, revenue: n(o.Revenue), withCustomer: n(withCustomer.N) },
    branches: branches.map((b) => ({ branchId: b.BranchID == null ? null : n(b.BranchID), name: b.BranchID == null ? 'توصيل' : String(b.BranchName ?? `فرع ${b.BranchID}`), orders: n(b.Orders), revenue: n(b.Revenue) })),
    topProducts: top.map((r) => ({ proId: n(r.ProID), name: String(r.NameAr), qty: n(r.Qty), revenue: n(r.Revenue) })),
  };
  if (n(ready.SalonReady) !== 1) return out;
  const s = (await req().query(`
    SELECT
      (SELECT COUNT(DISTINCT vp.SaleInvID) FROM dbo.TblCommerceVisitProduct vp WHERE vp.TenantId=@t AND vp.CreatedAt>=${FROM}) AS Visits,
      (SELECT COUNT(*) FROM dbo.TblCommerceVisitProduct vp WHERE vp.TenantId=@t AND vp.CreatedAt>=${FROM}) AS VisitProducts,
      (SELECT COUNT(*) FROM dbo.TblCommerceVisitProduct vp
         JOIN dbo.TblinvServHead vh ON vh.invID=vp.SaleInvID AND vh.invType=N'مبيعات'
       WHERE vp.TenantId=@t AND vp.CreatedAt>=${FROM} AND vp.ClientID IS NOT NULL AND EXISTS(
         SELECT 1 FROM dbo.TblinvServHead h JOIN dbo.TblinvServDetail d ON d.invID=h.invID AND d.invType=h.invType
         WHERE h.invType=N'مبيعات' AND h.ClientID=vp.ClientID AND d.ProID=vp.ProID AND h.invID<>vp.SaleInvID AND h.invDate>=vh.invDate)) AS BoughtAfterVisit,
      (SELECT COUNT(*) FROM dbo.TblCommerceTrialRequest tr WHERE tr.TenantId=@t AND tr.CreatedAt>=${FROM}) AS TrialsRequested,
      (SELECT COUNT(*) FROM dbo.TblCommerceTrialRequest tr WHERE tr.TenantId=@t AND tr.CreatedAt>=${FROM} AND tr.Status=N'TRIED') AS TrialsTried,
      (SELECT COUNT(*) FROM dbo.TblCommerceTrialRequest tr WHERE tr.TenantId=@t AND tr.CreatedAt>=${FROM} AND tr.Status=N'TRIED' AND EXISTS(
         SELECT 1 FROM dbo.TblCommerceVariant v JOIN dbo.TblinvServDetail d ON d.ProID=v.ProID
           JOIN dbo.TblinvServHead h ON h.invID=d.invID AND h.invType=d.invType
         WHERE v.CommerceProductID=tr.CommerceProductID AND h.invType=N'مبيعات' AND h.ClientID=tr.ClientID AND h.invDate>=CAST(tr.TriedAt AS date))) AS BoughtAfterTry`)).recordset[0] as Row;
  return { ...out, salon: { visits: n(s.Visits), visitProducts: n(s.VisitProducts), boughtAfterVisit: n(s.BoughtAfterVisit),
    trialsRequested: n(s.TrialsRequested), trialsTried: n(s.TrialsTried), boughtAfterTry: n(s.BoughtAfterTry) } };
}
export type StoreReport = Awaited<ReturnType<typeof storeReport>>;
