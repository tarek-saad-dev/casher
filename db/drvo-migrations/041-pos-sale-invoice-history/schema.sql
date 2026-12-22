-- Additive high-water lookup and uniqueness for committed POS request invoices.
-- Preserve immutable 024 checksum. Pending reservations have NULL InvID.
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
GO
IF OBJECT_ID(N'dbo.TblPosSaleRequest',N'U') IS NULL
  THROW 51030,'POS request ledger missing; apply migration 024 first',1;
IF EXISTS(SELECT InvID FROM dbo.TblPosSaleRequest WHERE InvID IS NOT NULL GROUP BY InvID HAVING COUNT_BIG(*)>1)
  THROW 51031,'Duplicate historical POS invoice IDs; reconcile with reviewed plan before migration',1;
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblPosSaleRequest') AND name=N'UX_TblPosSaleRequest_CommittedInvoice')
  CREATE UNIQUE NONCLUSTERED INDEX UX_TblPosSaleRequest_CommittedInvoice ON dbo.TblPosSaleRequest(InvID)
    WHERE InvID IS NOT NULL;
GO
