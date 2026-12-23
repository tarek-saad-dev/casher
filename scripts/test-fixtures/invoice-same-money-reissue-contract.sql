-- MODEL CONTRACT ONLY: all objects are isolated scratch names, NOT production schema/trigger.
SET XACT_ABORT ON;
CREATE TABLE dbo.ModelHead(Id int PRIMARY KEY,Tenant uniqueidentifier NOT NULL,Branch int NOT NULL,Amount decimal(10,2),Active bit);
CREATE TABLE dbo.ModelCash(Id int IDENTITY PRIMARY KEY,InvoiceId int,Tenant uniqueidentifier,Branch int,Amount decimal(10,2),Method int);
CREATE TABLE dbo.ModelRegistry(Tenant uniqueidentifier,SaleId int,CashId int,PRIMARY KEY(Tenant,SaleId),UNIQUE(CashId));
CREATE TABLE dbo.ModelPayment(InvoiceId int PRIMARY KEY,Method int,Amount decimal(10,2));
CREATE TABLE dbo.ModelEvent(OldId int PRIMARY KEY,NewId int UNIQUE,Tenant uniqueidentifier,Branch int,CashId int,Amount decimal(10,2));
GO
CREATE TRIGGER dbo.ModelAutoReceipt ON dbo.ModelHead AFTER INSERT AS
BEGIN
  INSERT dbo.ModelCash(InvoiceId,Tenant,Branch,Amount,Method)
  SELECT i.Id,i.Tenant,i.Branch,i.Amount,1 FROM inserted i
  WHERE NOT EXISTS(SELECT 1 FROM dbo.ModelRegistry r JOIN dbo.ModelCash c ON c.Id=r.CashId
    WHERE r.Tenant=i.Tenant AND r.SaleId=i.Id AND c.Tenant=i.Tenant AND c.Branch=i.Branch AND c.InvoiceId=i.Id AND c.Amount=i.Amount);
END;
GO
DECLARE @tenant uniqueidentifier='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
INSERT dbo.ModelHead VALUES(101,@tenant,1,800,1);
DECLARE @cash int=(SELECT Id FROM dbo.ModelCash WHERE InvoiceId=101);
INSERT dbo.ModelRegistry VALUES(@tenant,101,@cash);
INSERT dbo.ModelPayment VALUES(101,1,800);
-- Reissue receives the exact old receipt and amount; no new money is posted.
BEGIN TRAN;
IF NOT EXISTS(SELECT 1 FROM dbo.ModelHead WITH(UPDLOCK,HOLDLOCK) WHERE Id=101 AND Tenant=@tenant AND Branch=1 AND Amount=800 AND Active=1) THROW 51001,'Original ownership mismatch',1;
IF NOT EXISTS(SELECT 1 FROM dbo.ModelRegistry r JOIN dbo.ModelCash c ON c.Id=r.CashId JOIN dbo.ModelPayment p ON p.InvoiceId=r.SaleId
  WHERE r.Tenant=@tenant AND r.SaleId=101 AND c.Id=@cash AND c.InvoiceId=101 AND c.Branch=1 AND c.Amount=800 AND p.Amount=c.Amount AND p.Method=c.Method) THROW 51001,'Original payment mismatch',1;
INSERT dbo.ModelEvent VALUES(101,102,@tenant,1,@cash,800);
UPDATE dbo.ModelRegistry SET SaleId=102 WHERE Tenant=@tenant AND SaleId=101 AND CashId=@cash;
UPDATE dbo.ModelCash SET InvoiceId=102 WHERE Id=@cash AND Tenant=@tenant AND Branch=1 AND InvoiceId=101;
UPDATE dbo.ModelPayment SET InvoiceId=102 WHERE InvoiceId=101 AND Amount=800 AND Method=1;
INSERT dbo.ModelHead VALUES(102,@tenant,1,800,1);
UPDATE dbo.ModelHead SET Active=0 WHERE Id=101 AND Tenant=@tenant AND Branch=1 AND Active=1;
IF (SELECT COUNT(*) FROM dbo.ModelCash)<>1 OR (SELECT SUM(Amount) FROM dbo.ModelCash)<>800 OR NOT EXISTS(SELECT 1 FROM dbo.ModelCash WHERE Id=@cash AND InvoiceId=102) THROW 51002,'Payment was duplicated',1;
IF (SELECT COUNT(*) FROM dbo.ModelHead WHERE Active=1)<>1 OR NOT EXISTS(SELECT 1 FROM dbo.ModelHead WHERE Id=102 AND Active=1) THROW 51002,'Live version mismatch',1;
COMMIT;
-- Duplicate original reissue and cross-tenant/cross-branch reject.
IF EXISTS(SELECT 1 FROM dbo.ModelHead WHERE Id=101 AND Tenant=@tenant AND Branch=1 AND Active=1)
  THROW 51003,'Old version still actionable',1;
IF EXISTS(SELECT 1 FROM dbo.ModelHead WHERE Id=102 AND Tenant='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' AND Branch=1 AND Active=1)
  THROW 51003,'Cross tenant leak',1;
IF EXISTS(SELECT 1 FROM dbo.ModelHead WHERE Id=102 AND Tenant=@tenant AND Branch=2 AND Active=1)
  THROW 51003,'Cross branch leak',1;
-- Failed second attempt after re-link must restore complete ownership/evidence.
BEGIN TRY
  BEGIN TRAN;
  INSERT dbo.ModelEvent VALUES(102,103,@tenant,1,@cash,800);
  UPDATE dbo.ModelRegistry SET SaleId=103 WHERE Tenant=@tenant AND SaleId=102;
  UPDATE dbo.ModelCash SET InvoiceId=103 WHERE Id=@cash;
  UPDATE dbo.ModelPayment SET InvoiceId=103 WHERE InvoiceId=102;
  THROW 51009,'Synthetic late failure',1;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  IF ERROR_NUMBER()<>51009 THROW;
END CATCH;
IF NOT EXISTS(SELECT 1 FROM dbo.ModelRegistry WHERE Tenant=@tenant AND SaleId=102 AND CashId=@cash)
 OR NOT EXISTS(SELECT 1 FROM dbo.ModelCash WHERE Id=@cash AND InvoiceId=102 AND Amount=800)
 OR NOT EXISTS(SELECT 1 FROM dbo.ModelPayment WHERE InvoiceId=102 AND Amount=800)
 OR EXISTS(SELECT 1 FROM dbo.ModelEvent WHERE OldId=102) THROW 51004,'Late rollback incomplete',1;
PRINT 'SYNTHETIC CONTRACT ONLY: one active new invoice, same cash ID/balance, exact registry and payment link, duplicate/foreign denial, atomic rollback PASS';
