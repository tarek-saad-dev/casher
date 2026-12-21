IF DB_NAME() <> N'CasherDeductionDdlSmoke' THROW 51090, 'Refusing non-disposable database', 1;
DECLARE @tenant uniqueidentifier='da1bbe10-94ab-42b3-88bf-76dd0905b201', @request uniqueidentifier=NEWID();
DECLARE @hash char(64)=REPLICATE('a',64);
INSERT dbo.TreasuryDeductionOffsetLink(TenantId,BranchId,OutCashMoveId,InCashMoveId,DeductionLedgerEntryId,CreatedByUserId,RequestKey,CommandHash)
VALUES(@tenant,7,101,102,201,1,@request,@hash);
IF (SELECT COUNT(*) FROM dbo.TreasuryDeductionOffsetLeg WHERE (CashMoveId=101 AND Leg=N'out') OR (CashMoveId=102 AND Leg=N'in'))<>2
  THROW 51091,'Expected two exact legs',1;
BEGIN TRY
  INSERT dbo.TreasuryDeductionOffsetLink(TenantId,BranchId,OutCashMoveId,InCashMoveId,DeductionLedgerEntryId,CreatedByUserId,RequestKey,CommandHash)
  VALUES(@tenant,7,103,104,202,1,NEWID(),@hash);
  THROW 51091,'Accepted voided deduction evidence',1;
END TRY BEGIN CATCH
  IF ERROR_NUMBER()<>51020 THROW;
END CATCH;
BEGIN TRY
  INSERT dbo.TreasuryDeductionOffsetLink(TenantId,BranchId,OutCashMoveId,InCashMoveId,DeductionLedgerEntryId,CreatedByUserId,RequestKey,CommandHash)
  VALUES(@tenant,7,105,106,204,1,NEWID(),@hash);
  THROW 51091,'Accepted unrelated exact-amount deduction evidence',1;
END TRY BEGIN CATCH
  IF ERROR_NUMBER()<>51020 THROW;
END CATCH;
BEGIN TRY
  INSERT dbo.TreasuryDeductionOffsetLink(TenantId,BranchId,OutCashMoveId,InCashMoveId,DeductionLedgerEntryId,CreatedByUserId,RequestKey,CommandHash)
  VALUES(@tenant,7,105,106,203,1,@request,@hash);
  THROW 51091,'Accepted duplicate tenant request',1;
END TRY BEGIN CATCH
  IF ERROR_NUMBER() NOT IN(2601,2627) THROW;
END CATCH;
BEGIN TRY
  INSERT dbo.TreasuryDeductionOffsetLink(TenantId,BranchId,OutCashMoveId,InCashMoveId,DeductionLedgerEntryId,CreatedByUserId,RequestKey,CommandHash)
  VALUES(@tenant,7,107,108,205,1,NEWID(),@hash);
  THROW 51091,'Accepted legacy advance as the canonical deduction debit',1;
END TRY BEGIN CATCH
  IF ERROR_NUMBER()<>51020 THROW;
END CATCH;
BEGIN TRY
  UPDATE dbo.TreasuryDeductionOffsetLink SET CreatedByUserId=2 WHERE RequestKey=@request;
  THROW 51091,'Allowed an immutable link update',1;
END TRY BEGIN CATCH
  IF ERROR_NUMBER()<>51021 THROW;
END CATCH;
IF (SELECT COUNT(*) FROM dbo.TreasuryDeductionOffsetLink)<>1 OR (SELECT COUNT(*) FROM dbo.TreasuryDeductionOffsetLeg)<>2
  THROW 51091,'A rejected operation left rows behind',1;
PRINT N'Disposable deduction DDL smoke passed.';
