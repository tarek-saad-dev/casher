import { isInternalPaymentTransferSql } from './internalPaymentTransferSql';

/** Match the published product-only rule for missing line types. */
export function dailySaleProductTypeSql(): string {
  return `COALESCE(
    NULLIF(LTRIM(RTRIM(d.ProType)), N''),
    CASE WHEN LOWER(LTRIM(RTRIM(ISNULL(cat.CatType, N'')))) = N'pro' THEN N'pro' END,
    NULLIF(LTRIM(RTRIM(p.ProType)), N'')
  )`;
}

/**
 * Report-only CUT service evidence. Persisted line types remain authoritative;
 * an unknown line can use positive, tenant-owned catalog typing or audited CUT
 * legacy IDs after the selected receipt cutoff. No name-only inference.
 */
export function dailySaleProductTypeWithVerifiedCutServicesSql(): string {
  const recorded = dailySaleProductTypeSql();
  const detail = "LOWER(LTRIM(RTRIM(ISNULL(d.ProType, N''))))";
  const item = "LOWER(LTRIM(RTRIM(ISNULL(p.ProType, N''))))";
  const category = "LOWER(LTRIM(RTRIM(ISNULL(cat.CatType, N''))))";
  const serv = "(N'serv', N'service', N'services')";
  const pro = "(N'pro', N'product', N'products')";
  return `CASE WHEN
    UPPER(LTRIM(RTRIM(ISNULL(tenant.Code, N'')))) = N'CASHER_BOOT'
    AND scopedReceipt.LatestReceiptDate >= CONVERT(date, '20261201', 112)
    THEN CASE
      WHEN ${detail} IN ${serv} THEN N'serv'
      WHEN ${detail} IN (N'pro', N'product') THEN ${detail}
      WHEN ${detail} = N'products' THEN N'pro'
      WHEN (${item} IN ${pro} OR ${category} IN ${pro})
        AND (${item} IN ${serv} OR ${category} IN ${serv}) THEN NULL
      WHEN ${item} IN ${pro} OR ${category} IN ${pro} THEN ${recorded}
      WHEN ${item} IN ${serv} OR ${category} IN ${serv} THEN N'serv'
      WHEN EXISTS (
        SELECT 1 FROM (VALUES
          (1047, N'Fade Cut'), (1049, N'Advanced Cut'), (1050, N'Wavy Styling'),
          (1057, N'Full Highlights'), (1077, N'Onix Argan Medium Hair Protein'), (1078, N'Styling')
        ) verified(ProID, ProName)
        WHERE verified.ProID = p.ProID
          AND verified.ProName COLLATE Latin1_General_100_BIN2 = LTRIM(RTRIM(p.ProName)) COLLATE Latin1_General_100_BIN2
      ) THEN N'serv'
      ELSE ${recorded} END
    ELSE ${recorded} END`;
}

/** Incoming only; accept split rows only with the configured category and a generated receipt note. */
export function operationalSettlementSql(): string {
  const reversalPrefix = 'إلغاء فاتورة ';
  const reversalSuffix = ' - عكس تسوية الدفع المختلط';
  const reversedId = `TRY_CONVERT(int, REPLACE(REPLACE(cm.Notes, N'${reversalPrefix}', N''), N'${reversalSuffix}', N''))`;
  return `CASE WHEN cm.invType = N'ايرادات' AND cm.inOut = N'in' AND (
    (cat.CatName = N'تحويل تسوية مستحقات موظف'
      AND cm.Notes LIKE N'تحويل تسوية مستحقات موظف بين الفروع #%')
    OR (
      EXISTS (SELECT 1 FROM dbo.TblSettingValues setting
              WHERE setting.Name = N'SplitIncomeCatID' AND TRY_CONVERT(int, setting.Value) = cm.ExpINID)
      AND (
        cm.Notes LIKE N'تسوية فاتورة [1-9]% - حساب التسوية إلى _%'
        OR (
          ${reversedId} > 0 AND cm.Notes = CONCAT(N'${reversalPrefix}', ${reversedId}, N'${reversalSuffix}')
          AND EXISTS (SELECT 1 FROM dbo.TblSettingValues clearing
                      WHERE clearing.Name = N'SplitClearingMethodID'
                        AND TRY_CONVERT(int, clearing.Value) = cm.PaymentMethodID)
        )
      )
    )
  ) THEN 1 ELSE 0 END`;
}

/**
 * Expects the same internal WHERE/filter bindings as the daily treasury total.
 * Return aggregate category data only: no customer or employee names or notes.
 */
export function dailyTreasuryIncomeGroupsSql(whereClause: string, professionalProof?: string): string {
  return `
    WITH Incoming AS (
      SELECT cm.ID AS CashMoveId, cm.GrandTolal AS Inflow, cm.invType AS InvoiceType,
        CASE WHEN cm.invType IN (N'مبيعات', N'مبيعات بالكارت') THEN cm.invID END AS InvoiceId,
        cat.ExpINID AS CategoryId, cat.CatName AS CategoryName,
        cm.IsEmployeePayrollIncome AS PayrollIncome, employeeMap.TxnKind AS EmployeeTxnKind,
        ${operationalSettlementSql()} AS OperationalSettlement,
        CASE WHEN ${isInternalPaymentTransferSql()} THEN 1 ELSE 0 END AS InternalPaymentTransfer
        ${professionalProof ? ', (' + professionalProof + ') AS ProfessionalCashInKind' : ''}
      FROM dbo.TblCashMove cm
      LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
      LEFT JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID AND cat.TenantId = @tenantId
      OUTER APPLY (
        SELECT TOP (1) m.TxnKind
        FROM dbo.TblExpCatEmpMap m
        INNER JOIN dbo.TblEmp e ON e.EmpID = m.EmpID AND e.TenantId = @tenantId
        WHERE m.ExpINID = cat.ExpINID AND m.IsActive = 1
        ORDER BY m.ID DESC
      ) employeeMap
      WHERE ${whereClause} AND cm.inOut = N'in'
    )
    SELECT SUM(Inflow) AS Inflow, COUNT_BIG(*) AS CashMoveCount, MIN(CashMoveId) AS CashMoveIdMin,
      MAX(CashMoveId) AS CashMoveIdMax, SUM(CONVERT(bigint, CashMoveId)) AS CashMoveIdSum,
      InvoiceType, InvoiceId, CategoryId, CategoryName,
      PayrollIncome, EmployeeTxnKind, OperationalSettlement, InternalPaymentTransfer,
      ${professionalProof ? 'ProfessionalCashInKind,' : ''}
      NULL AS EmployeeId, NULL AS EmployeeName, NULL AS UnnamedMoveId
    FROM Incoming
    GROUP BY InvoiceType, InvoiceId, CategoryId, CategoryName, PayrollIncome,
             EmployeeTxnKind, OperationalSettlement, InternalPaymentTransfer${professionalProof ? ', ProfessionalCashInKind' : ''};`;
}

export function dailyTreasuryIncomeSql(
  whereClause: string,
  includeInvoiceEvidence = false,
  professionalProof?: string,
): string {
  return `${dailyTreasuryIncomeGroupsSql(whereClause, professionalProof)}

    SELECT h.invType AS InvoiceType, h.invID AS InvoiceId, d.ID AS DetailId,
      d.ProID AS ProductId, ${includeInvoiceEvidence ? 'p.ProName' : 'NULL'} AS ProductName,
      ${dailySaleProductTypeWithVerifiedCutServicesSql()} AS ProductType,
      ${includeInvoiceEvidence ? 'd.ProType AS RecordedLineType, p.ProType AS CatalogType, cat.CatType AS CategoryType,' : ''}
      d.EmpID AS EmployeeId, NULL AS EmployeeName,
      CASE WHEN ISNULL(d.SValue, 0) > 0 THEN ISNULL(d.SValue, 0) - ISNULL(d.DisVal, 0)
           ELSE ISNULL(d.Qty, 1) * ISNULL(d.SPrice, 0) - ISNULL(d.DisVal, 0) END AS LineNet
    FROM dbo.TblinvServHead h
    INNER JOIN dbo.TblinvServDetail d ON d.invID = h.invID AND d.invType = h.invType
    LEFT JOIN dbo.TblPro p ON p.ProID = d.ProID AND p.TenantId = @tenantId
    LEFT JOIN dbo.TblCat cat ON cat.CatID = p.CatID AND cat.TenantId = p.TenantId
    LEFT JOIN dbo.Tenant tenant ON tenant.TenantId = p.TenantId
    CROSS APPLY (
      SELECT TOP (1) cm.invDate AS LatestReceiptDate
      FROM dbo.TblCashMove cm
      LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
      WHERE ${whereClause} AND cm.inOut = N'in' AND cm.invID = h.invID AND cm.invType = h.invType
      ORDER BY cm.invDate DESC
    ) scopedReceipt
    WHERE h.BranchID = @branchId AND h.invType IN (N'مبيعات', N'مبيعات بالكارت')
    ORDER BY h.invType, h.invID, d.ID;
  `;
}
