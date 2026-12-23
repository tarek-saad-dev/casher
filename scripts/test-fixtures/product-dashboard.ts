import { PRODUCT_REPORT_SQL } from '../../src/lib/reports/productInvoiceReport';

const bind = (branchId: number) => `DECLARE @branchId int = ${branchId}, @startDate date = '20261201',
@endDate date = '20261231', @offset int = 0, @pageSize int = 50;`;
console.log(`
SET NOCOUNT ON;
CREATE TABLE dbo.TblinvServHead (invID int, invType nvarchar(30), BranchID int, invDate date, GrandTotal decimal(19,2));
CREATE TABLE dbo.TblinvServDetail (invID int, invType nvarchar(30), ProID int, ProType nvarchar(30), Qty decimal(10,3));
CREATE TABLE dbo.TblPro (ProID int, ProType nvarchar(30), CatID int, TenantId int, ProName nvarchar(255));
CREATE TABLE dbo.TblCat (CatID int, CatType nvarchar(30), TenantId int);
CREATE TABLE dbo.Location (LegacyBranchId int, TenantId int);
INSERT dbo.Location VALUES (1,101),(2,202);
INSERT dbo.TblPro VALUES (1,N'pro',1,101,N'Local shampoo'), (1,N'pro',1,202,N'Foreign shampoo'),
 (2,N'product',1,101,N'Local conditioner'), (9,N'serv',2,101,N'Service');
INSERT dbo.TblCat VALUES (1,N'pro',101),(2,N'serv',101);
INSERT dbo.TblinvServHead VALUES (101,N'مبيعات',1,'20261201',100.25), (102,N'مبيعات',1,'20261231',149.75),
 (103,N'مبيعات',1,'20261215',300), (104,N'مبيعات',1,'20261130',400), (202,N'مبيعات',2,'20261211',700);
INSERT dbo.TblinvServDetail VALUES (101,N'مبيعات',1,N'pro',2.5), (102,N'مبيعات',2,NULL,1),
 (103,N'مبيعات',2,N'pro',900),(103,N'مبيعات',9,N'serv',1), (104,N'مبيعات',1,N'pro',400), (202,N'مبيعات',1,N'pro',50);
${bind(1)}
${PRODUCT_REPORT_SQL}
GO
-- Peer header has the same typed key in another branch; preserve old sales,
-- but refuse to use the unscoped detail association for the dashboard.
INSERT dbo.TblinvServHead VALUES (101,N'مبيعات',2,'20261202',15);
UPDATE dbo.TblinvServDetail SET Qty=NULL WHERE invID=102;
${bind(1)}
${PRODUCT_REPORT_SQL}
GO
${bind(3)}
${PRODUCT_REPORT_SQL}
`);
