-- Extend the EXISTING voucher ledger, never create a parallel wallet.
-- Existing 20% rows remain byte-for-byte unchanged. Nonlegacy vouchers
-- must reference the same tenant/claim in the allocation ledger.
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF COL_LENGTH(N'dbo.TblReferralDiscountVoucher',N'AllocationClaimID') IS NULL
 BEGIN
  ALTER TABLE dbo.TblReferralDiscountVoucher ADD AllocationClaimID BIGINT NULL;
  EXEC(N'ALTER TABLE dbo.TblReferralDiscountVoucher WITH CHECK ADD CONSTRAINT FK_ReferralVoucher_Allocation
    FOREIGN KEY(TenantId,AllocationClaimID) REFERENCES dbo.ReferralProgramAllocation(TenantId,ClaimID);');
  ALTER TABLE dbo.TblReferralDiscountVoucher DROP CONSTRAINT CK_ReferralDiscountVoucher_Percent;
  EXEC(N'ALTER TABLE dbo.TblReferralDiscountVoucher WITH CHECK ADD CONSTRAINT CK_ReferralDiscountVoucher_Percent CHECK(
    (AllocationClaimID IS NULL AND DiscountPercent=20) OR
    (AllocationClaimID IS NOT NULL AND AllocationClaimID=ClaimID AND DiscountPercent>0 AND DiscountPercent<100)
  );');
 END;
 IF NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.TblReferralDiscountVoucher') AND name=N'FK_ReferralVoucher_Allocation' AND is_disabled=0 AND is_not_trusted=0)
  THROW 51936,'REFERRAL_VOUCHER_ALLOCATION_FK_MISSING',1;
 IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblReferralDiscountVoucher') AND name=N'CK_ReferralDiscountVoucher_Percent' AND is_disabled=0 AND is_not_trusted=0 AND definition LIKE N'%AllocationClaimID%')
  THROW 51937,'REFERRAL_VOUCHER_ALLOCATION_CHECK_MISSING',1;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
