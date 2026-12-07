-- CUT CLUB staging readiness: READ ONLY. Run through the existing private
-- staging connection as drvo_agent. No voucher codes or client identifiers.
SET NOCOUNT ON;
SET LOCK_TIMEOUT 5000;
IF DB_NAME()<>N'last132_agent' OR SUSER_SNAME()<>N'drvo_agent'
  THROW 51970,'CUT_CLUB_STAGING_ONLY',1;
DECLARE @tenant uniqueidentifier='413d433e-f36b-1410-8820-009ec495c7e1';

SELECT DB_NAME() AS DatabaseName,SUSER_SNAME() AS LoginName,
  (SELECT compatibility_level FROM sys.databases WHERE name=DB_NAME()) AS CompatibilityLevel;
DECLARE @required TABLE (Name sysname PRIMARY KEY);
INSERT @required(Name)
SELECT name FROM (VALUES(N'Tenant'),(N'Location'),(N'TblPaymentMethods'),(N'TblSettingValues'),
 (N'TblClient'),(N'TblClientInventory'),(N'TblLoyaltyStoreItem'),(N'TblPro'),
 (N'TblinvServHead'),(N'TblinvServDetail'),(N'TblinvServPayment'),(N'TblCashMove'),
 (N'TblInventoryUsageLog'),(N'CutClubVoucherInvoiceClaim'),(N'TblPosSaleRequest'),
 (N'TreasuryMovementRegistry'),(N'TblLoyaltyPointLedger'),(N'TblSensitiveActionAuditLog')) AS required(name);
SELECT Name AS RequiredObject,
 CASE WHEN OBJECT_ID(N'dbo.'+Name,N'U') IS NOT NULL THEN 'PASS' ELSE 'BLOCKED' END AS Status
FROM @required ORDER BY Name;
IF EXISTS(SELECT 1 FROM @required WHERE OBJECT_ID(N'dbo.'+Name,N'U') IS NULL)
BEGIN
 SELECT 'BLOCKED_SCHEMA' AS Result;
 RETURN;
END;
IF (SELECT compatibility_level FROM sys.databases WHERE name=DB_NAME())<130
BEGIN
 SELECT 'BLOCKED_COMPATIBILITY' AS Result;
 RETURN;
END;

SELECT N'InsCashMoveSales' AS ObjectName,
 CONVERT(varchar(64),HASHBYTES('SHA2_256',OBJECT_DEFINITION(t.object_id)),2) AS DefinitionHash,
 t.is_disabled AS Disabled,
 CASE WHEN OBJECT_DEFINITION(t.object_id) LIKE N'%CUT_CLUB_ZERO_PAYMENT_STAGING_GUARD%' THEN 1 ELSE 0 END AS CutClubMarker,
 CASE WHEN OBJECT_DEFINITION(t.object_id) LIKE N'%DECEMBER_ZERO_PAYMENT_STAGING_GUARD%' THEN 1 ELSE 0 END AS DecemberMarker
FROM sys.triggers t WHERE t.object_id=OBJECT_ID(N'dbo.InsCashMoveSales')
 AND t.parent_id=OBJECT_ID(N'dbo.TblinvServHead');
SELECT N'sp_Loyalty_EarnPointsFromSale' AS ObjectName,
 CONVERT(varchar(64),HASHBYTES('SHA2_256',OBJECT_DEFINITION(OBJECT_ID(N'dbo.sp_Loyalty_EarnPointsFromSale'))),2) AS DefinitionHash;
SELECT name AS AdditionalHeaderTrigger,is_disabled AS Disabled,
 CONVERT(varchar(64),HASHBYTES('SHA2_256',OBJECT_DEFINITION(object_id)),2) AS DefinitionHash
FROM sys.triggers WHERE parent_id=OBJECT_ID(N'dbo.TblinvServHead')
 AND object_id<>OBJECT_ID(N'dbo.InsCashMoveSales') ORDER BY name;

-- Dynamic read batch is compiled only after the required object guard.
-- A missing table can therefore be reported instead of aborting compilation.
EXEC sys.sp_executesql N'
SELECT LegacyBranchId,Status,
 CASE WHEN LegacyBranchId=2 THEN ''BLOCKED_TEST_BRANCH'' ELSE ''REQUIRES_EXPLICIT_APPROVAL'' END AS ReleaseStatus
FROM dbo.Location WHERE TenantId=@tenant ORDER BY LegacyBranchId;
SELECT PaymentID,PaymentMethod FROM dbo.TblPaymentMethods
 WHERE TenantId=@tenant AND PaymentMethod IN(N''بدون تحصيل - CUT CLUB'',N''بدون تحصيل - عرض ديسمبر'');
SELECT Name,Value FROM dbo.TblSettingValues
 WHERE Name IN(N''SplitClearingMethodID'',N''SplitExpenseCatID'',N''SplitIncomeCatID'');

SELECT m.ItemID,m.ServiceID AS ApprovedServiceID,si.ServiceID AS StoredServiceID,
 p.SPrice1 AS CurrentPrice,
 CASE WHEN si.ItemID IS NOT NULL AND si.ItemType=N''FREE_SERVICE'' AND si.IsActive=1
   AND si.SalonID IS NULL AND (si.ServiceID IS NULL OR si.ServiceID=m.ServiceID)
   AND p.ProID IS NOT NULL AND p.isDeleted=0 AND p.SPrice1>0 THEN ''PASS'' ELSE ''BLOCKED'' END AS MappingStatus
FROM (VALUES(15,39),(16,22),(17,11),(18,9)) m(ItemID,ServiceID)
LEFT JOIN dbo.TblLoyaltyStoreItem si ON si.ItemID=m.ItemID
LEFT JOIN dbo.TblPro p ON p.ProID=m.ServiceID AND p.TenantId=@tenant
ORDER BY m.ItemID;
SELECT ci.ItemID,ci.Status,COUNT_BIG(*) AS VoucherCount
FROM dbo.TblClientInventory ci JOIN dbo.TblClient c ON c.ClientID=ci.ClientID
WHERE c.TenantId=@tenant AND ci.ItemID IN(15,16,17,18)
GROUP BY ci.ItemID,ci.Status ORDER BY ci.ItemID,ci.Status;

SELECT CASE WHEN
 (SELECT COUNT(*) FROM dbo.TblPaymentMethods WHERE TenantId=@tenant AND PaymentMethod=N''بدون تحصيل - CUT CLUB'')=1
 AND (SELECT COUNT(*) FROM dbo.TblSettingValues WHERE Name=N''SplitClearingMethodID'')=1
 AND EXISTS(SELECT 1 FROM dbo.TblPaymentMethods pm CROSS JOIN dbo.TblSettingValues s
   WHERE pm.TenantId=@tenant AND pm.PaymentMethod=N''بدون تحصيل - CUT CLUB''
   AND s.Name=N''SplitClearingMethodID'' AND TRY_CONVERT(int,s.Value)>0 AND pm.PaymentID<>TRY_CONVERT(int,s.Value)
   AND NOT EXISTS(SELECT 1 FROM dbo.TblPaymentMethods other WHERE other.TenantId=@tenant
     AND other.PaymentMethod=N''بدون تحصيل - عرض ديسمبر'' AND other.PaymentID=pm.PaymentID))
 THEN ''PASS'' ELSE ''BLOCKED'' END AS PaymentReadiness;
' ,N'@tenant uniqueidentifier',@tenant=@tenant;
-- No readiness claim is made automatically; an operator must review the
-- result, actual definitions, backups and approvals before the manual patch.
SELECT 'READ_ONLY_REPORT_COMPLETE' AS Result;
