import { productTargetDashboardReadSql } from '../../src/lib/reports/productTargetDashboardReadSql';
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

const targetBind = () => `${bind(1)} DECLARE @tenantId int=101;`;
console.log(`
GO
SET NOCOUNT ON;
ALTER TABLE dbo.TblinvServHead ADD UserID int;
GO
SET NOCOUNT ON;
UPDATE dbo.TblinvServHead SET UserID=11;
DELETE dbo.TblinvServHead WHERE invID=101 AND BranchID=2;
CREATE TABLE dbo.ProductTargetEarning(TenantID int,BranchID int,InvType nvarchar(20),InvID int,SellerEmpID int,
  OperatorUserID int,BusinessDate date,NetMinor bigint,EarnedMinor bigint,RequestID uniqueidentifier,ProvenCogsMinor bigint null);
CREATE TABLE dbo.ProductTargetCorrectionLink(CorrectionEventId uniqueidentifier,TenantID int,BranchID int,InvType nvarchar(20),InvID int,SourceRequestID uniqueidentifier,RevisionNo int,PriorCorrectionEventId uniqueidentifier null,Kind nvarchar(30),EffectiveCogsMinor bigint null);
CREATE TABLE dbo.TblInvoiceCorrectionEvent(CorrectionEventId uniqueidentifier,TenantId int,BranchId int,InvoiceType nvarchar(20),InvoiceId int,Disposition nvarchar(20),ReversalVerified bit,BeforeTotal decimal(19,2),AfterTotal decimal(19,2));
CREATE TABLE dbo.ProductTargetLedgerPosting(PostingID int,TenantID int,BranchID int,InvType nvarchar(20),InvID int,
  SourceRequestID uniqueidentifier,SourceVersion int,SellerEmpID int,OperatorUserID int,ActorUserID int,
  BusinessDate date,PostingDate date,PayrollMonth nvarchar(7),NetMinor bigint,EarnedMinor bigint,
  Kind nvarchar(10),OriginalPostingID int,ReversalProofID int,LedgerEntryID int,OperationRequestID uniqueidentifier);
CREATE TABLE dbo.ProductTargetEarningReversalProof(OriginalPostingID int,TenantID int,BranchID int,InvType nvarchar(20),InvID int);
CREATE TABLE dbo.ProductTargetPayoutAllocation(AllocationID int,TenantID int,BranchID int,SellerEmpID int,PayrollMonth nvarchar(7),
  CreditPostingID int,PayoutLedgerEntryID int,AmountMinor bigint,Kind nvarchar (10),OriginalAllocationID int,OperationRequestID uniqueidentifier);
CREATE TABLE dbo.TblEmp (EmpID int,TenantId int,EmpName nvarchar(255));
CREATE TABLE dbo.TblEmpLedgerEntry (ID int,EmpID int,BranchID int,EntryDate date,PayrollMonth nvarchar(7),Amount decimal(12,2),RefType nvarchar(60),
  RefID int,CashMoveID int,IsVoided bit,EntryReason nvarchar(60),EntryDirection nvarchar(10));
CREATE TABLE dbo.TblCashMove(ID int,BranchID int,ExpINID int,PaymentMethodID int, invDate date, invType nvarchar(20), inOut nvarchar(10),
  GrandTolal decimal(12,2), IsReversed bit, ReversalOfCashMoveId int);
CREATE TABLE dbo.TblExpINCat (ExpINID int,TenantId int,ExpINType nvarchar(20));
CREATE TABLE dbo.TblPaymentMethods (PaymentID int,TenantId int);
CREATE TABLE dbo.TblExpCatEmpMap (ExpINID int,EmpID int,TxnKind nvarchar(20),IsActive bit);
INSERT dbo.TblEmp VALUES(4,101,N'Exact seller'),(4,202,N'Foreign seller'),(8,101,N'Unposted seller');
INSERT dbo.TblinvServHead VALUES (106,N'مبيعات',1,'20261220',0,11);
INSERT dbo.TblinvServDetail VALUES (106,N'مبيعات',1,N'pro',1);
INSERT dbo.ProductTargetEarning VALUES
 (101,1,N'مبيعات',101,4,11,'20261201',10025,2005,'00000000-0000-0000-0000-000000000001',4000),
 (101,1,N'مبيعات',102,8,11,'20261231',14975,2995,'00000000-0000-0000-0000-000000000002',NULL),
 (101,1,N'مبيعات',106,4,11,'20261220',0,0,'00000000-0000-0000-0000-000000000003',1000);
INSERT dbo.ProductTargetLedgerPosting VALUES
 (1,101,1,N'مبيعات',101,'00000000-0000-0000-0000-000000000001',1,4,11,11,'20261201','20261201','2026-12',10025,2005,N'credit',NULL,NULL,51,'00000000-0000-0000-0000-000000000001');
INSERT dbo.TblEmpLedgerEntry VALUES
 (51,4,1,'20261201','2026-12',20.05,N'ProductTargetLedgerPosting',1,NULL,0,N'product_target',N'credit'),
 (52,4,1,'20261215','2026-12',9.00,N'TblCashMove',17,17,0,N'advance',N'debit');
INSERT dbo.TblCashMove VALUES(17,1,5,6,'20261215',N'مصروفات',N'out',9.00,0,NULL);
INSERT dbo.TblExpINCat VALUES(5,101,N'مصروفات');
INSERT dbo.TblPaymentMethods VALUES(6,101);
INSERT dbo.TblExpCatEmpMap VALUES(5,4,N'advance',1);
INSERT dbo.ProductTargetPayoutAllocation VALUES
 (1,101,1,4,'2026-12',1,52,600,N'allocate',NULL,'00000000-0000-0000-0000-000000000004');
${targetBind()}
${productTargetDashboardReadSql(true)}
GO
INSERT dbo.ProductTargetPayoutAllocation VALUES
 (2,101,1,4,'2026-12',1,52,400,N'allocate',NULL,'00000000-0000-0000-0000-000000000005');
${targetBind()}
${productTargetDashboardReadSql(true)}
GO
INSERT dbo.ProductTargetPayoutAllocation VALUES
 (3,101,1,4,'2026-12',1,52,400,N'reverse',2,'00000000-0000-0000-0000-000000000006');
${targetBind()}
${productTargetDashboardReadSql(true)}
GO
INSERT dbo.TblInvoiceCorrectionEvent VALUES('00000000-0000-0000-0000-000000000007',101,1,N'مبيعات',101,N'edit',1,100.25,100.25);
INSERT dbo.ProductTargetCorrectionLink VALUES('00000000-0000-0000-0000-000000000007',101,1,N'مبيعات',101,'00000000-0000-0000-0000-000000000001',2,NULL,N'unchanged_credit',NULL);
${targetBind()}
${productTargetDashboardReadSql(true)}
GO
INSERT dbo.ProductTargetEarningReversalProof VALUES(1,101,1,N'مبيعات',101);
${targetBind()}
${productTargetDashboardReadSql(true)}
`);
