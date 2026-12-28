#!/usr/bin/env npx tsx
/**
 * CUT STORE phase 0 — read only, on the VPS.
 * What the cashier already holds for retail products: catalog, per-branch stock, stock movements,
 * product sales at the POS (last 90 days), purchases and transfers. Product names and aggregate
 * numbers only: no customer names, phones or client ids. No writes.
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
const moduleWithLoad = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const originalModuleLoad = moduleWithLoad._load;
moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalModuleLoad.call(moduleWithLoad, request, parent, isMain);
};

const PRODUCT = `(LOWER(ISNULL(c.CatType,N''))=N'pro' OR LOWER(ISNULL(p.ProType,N'')) IN (N'pro',N'product'))`;

const QUERIES: Array<[string, string]> = [
  ['TblPro columns', `SELECT STRING_AGG(name, ', ') WITHIN GROUP (ORDER BY column_id) AS Cols FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.TblPro')`],
  ['Branches', `SELECT BranchID, BranchName FROM dbo.TblBranch ORDER BY BranchID`],
  ['Catalog summary', `
    SELECT COUNT(*) AS Products,
      SUM(CASE WHEN ISNULL(p.isDeleted,0)=0 THEN 1 ELSE 0 END) AS Active,
      SUM(CASE WHEN NULLIF(LTRIM(RTRIM(p.ImageUrl)),N'') IS NOT NULL THEN 1 ELSE 0 END) AS WithImage,
      SUM(CASE WHEN NULLIF(LTRIM(RTRIM(p.Barcode)),N'') IS NOT NULL THEN 1 ELSE 0 END) AS WithBarcode,
      SUM(CASE WHEN NULLIF(LTRIM(RTRIM(p.ProductCode)),N'') IS NOT NULL THEN 1 ELSE 0 END) AS WithCode,
      SUM(CASE WHEN NULLIF(LTRIM(RTRIM(p.Brand)),N'') IS NOT NULL THEN 1 ELSE 0 END) AS WithBrand,
      SUM(CASE WHEN NULLIF(LTRIM(RTRIM(p.Description)),N'') IS NOT NULL THEN 1 ELSE 0 END) AS WithDescription,
      SUM(CASE WHEN ISNULL(p.PPrice,0)>0 THEN 1 ELSE 0 END) AS WithCost,
      SUM(CASE WHEN ISNULL(p.SPrice1,0)>0 THEN 1 ELSE 0 END) AS WithPrice,
      COUNT(DISTINCT p.TenantId) AS Tenants
    FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID WHERE ${PRODUCT}`],
  ['Product categories', `
    SELECT c.CatID, c.CatName, COUNT(*) AS Products, SUM(CASE WHEN ISNULL(p.isDeleted,0)=0 THEN 1 ELSE 0 END) AS Active
    FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID WHERE ${PRODUCT}
    GROUP BY c.CatID, c.CatName ORDER BY Products DESC`],
  ['Brands', `
    SELECT TOP 30 ISNULL(NULLIF(LTRIM(RTRIM(p.Brand)),N''),N'(none)') AS Brand, COUNT(*) AS Products
    FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID WHERE ${PRODUCT} AND ISNULL(p.isDeleted,0)=0
    GROUP BY ISNULL(NULLIF(LTRIM(RTRIM(p.Brand)),N''),N'(none)') ORDER BY Products DESC`],
  ['Active products (all)', `
    SELECT p.ProID, ISNULL(NULLIF(LTRIM(RTRIM(p.ProNameAr)),N''),p.ProName) AS Name, p.Brand, c.CatName,
      p.PPrice AS Cost, p.SPrice1 AS Price, p.StockUnit,
      CASE WHEN NULLIF(LTRIM(RTRIM(p.ImageUrl)),N'') IS NULL THEN 0 ELSE 1 END AS HasImage,
      CASE WHEN NULLIF(LTRIM(RTRIM(p.Barcode)),N'') IS NULL THEN 0 ELSE 1 END AS HasBarcode
    FROM dbo.TblPro p LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
    WHERE ${PRODUCT} AND ISNULL(p.isDeleted,0)=0 ORDER BY c.CatName, Name`],
  ['Branch stock', `
    SELECT bi.BranchID, COUNT(*) AS BalanceRows,
      SUM(CASE WHEN bi.QtyOnHand>0 THEN 1 ELSE 0 END) AS InStock,
      SUM(CASE WHEN bi.QtyOnHand<0 THEN 1 ELSE 0 END) AS Negative,
      SUM(bi.QtyOnHand) AS TotalQty,
      SUM(CASE WHEN bi.QtyOnHand>0 THEN bi.QtyOnHand*ISNULL(p.PPrice,0) ELSE 0 END) AS ValueAtCost,
      SUM(CASE WHEN bi.ReorderLevel IS NOT NULL THEN 1 ELSE 0 END) AS WithReorder
    FROM dbo.TblBranchInventory bi JOIN dbo.TblPro p ON p.ProID=bi.ProID GROUP BY bi.BranchID ORDER BY bi.BranchID`],
  ['Stock policy', `SELECT TenantId, AllowNegativeStock FROM dbo.TblInventoryStockPolicy`],
  ['Movements 90 days by type', `
    SELECT BranchID, MovementType, COUNT(*) AS Moves, SUM(QuantityDelta) AS Qty
    FROM dbo.TblInventoryMovement WHERE CreatedAt>=DATEADD(DAY,-90,SYSUTCDATETIME())
    GROUP BY BranchID, MovementType ORDER BY BranchID, Moves DESC`],
  ['Movements all time by type', `
    SELECT MovementType, COUNT(*) AS Moves, MIN(CreatedAt) AS FirstAt, MAX(CreatedAt) AS LastAt
    FROM dbo.TblInventoryMovement GROUP BY MovementType ORDER BY Moves DESC`],
  ['Sales invoices 90 days with products', `
    WITH inv AS (
      SELECT h.invID, h.invType, h.BranchID,
        MAX(CASE WHEN ${PRODUCT} THEN 1 ELSE 0 END) AS HasProduct,
        MIN(CASE WHEN ${PRODUCT} THEN 1 ELSE 0 END) AS OnlyProducts
      FROM dbo.TblinvServHead h
      JOIN dbo.TblinvServDetail d ON d.invID=h.invID AND d.invType=h.invType
      JOIN dbo.TblPro p ON p.ProID=d.ProID LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
      WHERE h.invType=N'مبيعات' AND ISNULL(h.isActive,N'no')=N'no' AND h.invDate>=DATEADD(DAY,-90,CAST(GETDATE() AS date))
      GROUP BY h.invID, h.invType, h.BranchID)
    SELECT BranchID, COUNT(*) AS Invoices, SUM(HasProduct) AS WithProduct, SUM(OnlyProducts) AS ProductsOnly
    FROM inv GROUP BY BranchID ORDER BY BranchID`],
  ['Product sales 90 days by branch', `
    SELECT h.BranchID, COUNT(*) AS Lines, SUM(d.Qty) AS Qty, SUM(ISNULL(d.SValue, d.SPrice*d.Qty)) AS GrossValue,
      SUM(ISNULL(d.SPriceAfterDis, ISNULL(d.SValue, d.SPrice*d.Qty))) AS AfterDiscount,
      SUM(ISNULL(d.PValue, ISNULL(d.PPrice,0)*d.Qty)) AS CostValue
    FROM dbo.TblinvServHead h
    JOIN dbo.TblinvServDetail d ON d.invID=h.invID AND d.invType=h.invType
    JOIN dbo.TblPro p ON p.ProID=d.ProID LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
    WHERE h.invType=N'مبيعات' AND ISNULL(h.isActive,N'no')=N'no' AND ${PRODUCT}
      AND h.invDate>=DATEADD(DAY,-90,CAST(GETDATE() AS date))
    GROUP BY h.BranchID ORDER BY h.BranchID`],
  ['Top products 90 days', `
    SELECT TOP 25 p.ProID, ISNULL(NULLIF(LTRIM(RTRIM(p.ProNameAr)),N''),p.ProName) AS Name,
      SUM(d.Qty) AS Qty, SUM(ISNULL(d.SValue, d.SPrice*d.Qty)) AS Value, COUNT(DISTINCT h.invID) AS Invoices
    FROM dbo.TblinvServHead h
    JOIN dbo.TblinvServDetail d ON d.invID=h.invID AND d.invType=h.invType
    JOIN dbo.TblPro p ON p.ProID=d.ProID LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
    WHERE h.invType=N'مبيعات' AND ISNULL(h.isActive,N'no')=N'no' AND ${PRODUCT}
      AND h.invDate>=DATEADD(DAY,-90,CAST(GETDATE() AS date))
    GROUP BY p.ProID, ISNULL(NULLIF(LTRIM(RTRIM(p.ProNameAr)),N''),p.ProName) ORDER BY Qty DESC`],
  ['Product sales by month (12 months)', `
    SELECT FORMAT(h.invDate,'yyyy-MM') AS Month, SUM(d.Qty) AS Qty, SUM(ISNULL(d.SValue, d.SPrice*d.Qty)) AS Value
    FROM dbo.TblinvServHead h
    JOIN dbo.TblinvServDetail d ON d.invID=h.invID AND d.invType=h.invType
    JOIN dbo.TblPro p ON p.ProID=d.ProID LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
    WHERE h.invType=N'مبيعات' AND ISNULL(h.isActive,N'no')=N'no' AND ${PRODUCT}
      AND h.invDate>=DATEADD(MONTH,-12,CAST(GETDATE() AS date))
    GROUP BY FORMAT(h.invDate,'yyyy-MM') ORDER BY Month`],
  ['Detail ProType values on product lines (90 days)', `
    SELECT ISNULL(d.ProType,N'(null)') AS LineProType, COUNT(*) AS Lines
    FROM dbo.TblinvServHead h JOIN dbo.TblinvServDetail d ON d.invID=h.invID AND d.invType=h.invType
    JOIN dbo.TblPro p ON p.ProID=d.ProID LEFT JOIN dbo.TblCat c ON c.CatID=p.CatID
    WHERE h.invType=N'مبيعات' AND ${PRODUCT} AND h.invDate>=DATEADD(DAY,-90,CAST(GETDATE() AS date))
    GROUP BY ISNULL(d.ProType,N'(null)')`],
  ['Purchases', `
    SELECT ISNULL(BranchID,0) AS BranchID, ISNULL(PostStatus,N'(null)') AS PostStatus, COUNT(*) AS Purchases
    FROM dbo.TblinvPurchaseHead GROUP BY ISNULL(BranchID,0), ISNULL(PostStatus,N'(null)')`],
  ['Transfers', `SELECT FromBranchID, ToBranchID, Status, COUNT(*) AS Transfers FROM dbo.TblInventoryTransfer GROUP BY FromBranchID, ToBranchID, Status`],
  ['Commerce-like tables already present', `
    SELECT name FROM sys.tables WHERE name LIKE N'%Order%' OR name LIKE N'%Commerce%' OR name LIKE N'%Shop%'
      OR name LIKE N'%Cart%' OR name LIKE N'%Supplier%' OR name LIKE N'%Variant%' OR name LIKE N'%Sku%' ORDER BY name`],
];

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    console.log(`Report at ${new Date().toISOString()}`);
    for (const [title, q] of QUERIES) {
      console.log(`\n=== ${title} ===`);
      try {
        const r = await pool.request().query(q);
        if (!r.recordset.length) { console.log('(no rows)'); continue; }
        for (const row of r.recordset) console.log(JSON.stringify(row));
      } catch (e) {
        console.log(`(query failed: ${e instanceof Error ? e.message : String(e)})`);
      }
    }
  } finally {
    await closePool().catch(() => undefined);
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
