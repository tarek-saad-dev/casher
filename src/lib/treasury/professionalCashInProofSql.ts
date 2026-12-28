import { STORE_NON_REVENUE_CASH_IN_CATEGORY, STORE_OTHER_BUSINESS_INCOME_CATEGORY } from '@/lib/accounting/storeIncome';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';

type Options = {
  hasLedger: boolean;
  hasSettlement: boolean;
  /** Existing compile-time SQL fragment, never a client parameter. */
  verifiedTipSql?: string;
};

/** Optional schema probe is separate so pre-migration SQL never names missing tables. */
export const PROFESSIONAL_CASH_IN_SCHEMA_SQL = `
  SELECT CASE WHEN OBJECT_ID(N'dbo.TblEmpLedgerEntry', N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'BranchID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'CashMoveID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'IsVoided') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'ID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'EmpID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'EntryReason') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'EntryDirection') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'EntryDate') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'RefType') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'RefID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpLedgerEntry', N'Amount') IS NOT NULL
    THEN 1 ELSE 0 END AS hasLedger,
    CASE WHEN OBJECT_ID(N'dbo.TblEmpBranchSettlement', N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'DestLedgerEntryID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'DestCashMoveID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'SourceCashMoveID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'SourceLedgerEntryID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'IsVoided') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'ReversalOfSettlementID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'SettlementID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'SettlementDate') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'SettlementType') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'Amount') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'SourceBranchID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'DestBranchID') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblEmpBranchSettlement', N'EmpID') IS NOT NULL
    THEN 1 ELSE 0 END AS hasSettlement;`;

const fundingCredit = `
  ISNULL(cm.IsEmployeePayrollIncome, 0) = 0
  AND EXISTS (
    SELECT 1 FROM dbo.TblEmpLedgerEntry fund
    INNER JOIN dbo.TblEmp fp ON fp.EmpID = fund.EmpID AND fp.TenantId = @tenantId
    WHERE fund.CashMoveID = cm.ID AND fund.RefType = N'TblCashMove' AND fund.RefID = cm.ID
      AND fund.BranchID = cm.BranchID AND fund.EntryDate = CONVERT(date, cm.invDate)
      AND fund.EntryReason = N'employee_funding' AND fund.EntryDirection = N'credit'
      AND ISNULL(fund.IsVoided, 0) = 0 AND fund.Amount = cm.GrandTolal
      AND (
        cm.EmpID = fund.EmpID
        OR (cm.EmpID IS NULL
          AND EXISTS (SELECT 1 FROM dbo.TblExpCatEmpMap fm
            WHERE fm.IsActive = 1 AND fm.TxnKind = N'revenue'
              AND fm.ExpINID = cat.ExpINID AND fm.EmpID = fund.EmpID))
      )
  )`;

/** Full header, two live cash legs and two typed ledger entries; no identity projection. */
export const employeeCashSettlement = `
  EXISTS (
    SELECT 1 FROM dbo.TblEmpBranchSettlement s
    INNER JOIN dbo.TblEmp sp ON sp.EmpID = s.EmpID AND sp.TenantId = @tenantId
    INNER JOIN dbo.Location srcLocation ON srcLocation.LegacyBranchId = s.SourceBranchID AND srcLocation.TenantId = @tenantId
    INNER JOIN dbo.TblCashMove outCash ON outCash.ID = s.SourceCashMoveID AND outCash.BranchID = s.SourceBranchID
    INNER JOIN dbo.TblEmpLedgerEntry incomingLedger ON s.DestLedgerEntryID = incomingLedger.ID
      AND incomingLedger.CashMoveID = cm.ID AND incomingLedger.RefID = s.SettlementID
      AND incomingLedger.RefType IN(N'EmpBranchSettlement',N'EmpBranchSettlement:dest') AND incomingLedger.EntryReason = N'settlement'
      AND incomingLedger.BranchID = cm.BranchID AND incomingLedger.EmpID = s.EmpID
      AND incomingLedger.EntryDirection = N'credit' AND incomingLedger.Amount = s.Amount
      AND incomingLedger.IsVoided = 0 AND incomingLedger.EntryDate = s.SettlementDate
    INNER JOIN dbo.TblEmpLedgerEntry outgoingLedger ON s.SourceLedgerEntryID = outgoingLedger.ID
      AND outgoingLedger.CashMoveID = outCash.ID AND outgoingLedger.RefID = s.SettlementID
      AND outgoingLedger.RefType IN(N'EmpBranchSettlement',N'EmpBranchSettlement:source') AND outgoingLedger.EntryReason = N'settlement'
      AND outgoingLedger.BranchID = s.SourceBranchID AND outgoingLedger.EmpID = s.EmpID
      AND outgoingLedger.EntryDirection = N'debit' AND outgoingLedger.Amount = s.Amount
      AND outgoingLedger.IsVoided = 0 AND outgoingLedger.EntryDate = s.SettlementDate
    WHERE s.DestCashMoveID = cm.ID AND s.DestBranchID = cm.BranchID AND s.SourceBranchID <> cm.BranchID
      AND s.SettlementType = N'cash_transfer' AND s.Amount = cm.GrandTolal
      AND s.IsVoided = 0 AND s.ReversalOfSettlementID IS NULL
      AND s.SettlementDate = CONVERT(date, cm.invDate) AND s.EmpID = cm.EmpID
      AND outCash.ID <> cm.ID AND outCash.invType = N'مصروفات' AND outCash.inOut = N'out'
      AND outCash.EmpID = s.EmpID AND outCash.GrandTolal = s.Amount
      AND CONVERT(date, outCash.invDate) = s.SettlementDate
      AND outCash.PaymentMethodID = cm.PaymentMethodID AND ${liveCashMovePredicate('outCash')}
      AND ((incomingLedger.RefType=N'EmpBranchSettlement' AND outgoingLedger.RefType=N'EmpBranchSettlement')
        OR (incomingLedger.RefType=N'EmpBranchSettlement:dest' AND outgoingLedger.RefType=N'EmpBranchSettlement:source'))
      AND (incomingLedger.RefType=N'EmpBranchSettlement' OR (
        EXISTS(SELECT 1 FROM dbo.TblExpINCat incomingCat WHERE incomingCat.ExpINID=cm.ExpINID AND incomingCat.TenantId=@tenantId AND incomingCat.ExpINType=N'ايرادات')
        AND EXISTS(SELECT 1 FROM dbo.TblExpINCat outgoingCat WHERE outgoingCat.ExpINID=outCash.ExpINID AND outgoingCat.TenantId=@tenantId AND outgoingCat.ExpINType=N'مصروفات')
        AND EXISTS(SELECT 1 FROM dbo.TblPaymentMethods method WHERE method.PaymentID=cm.PaymentMethodID AND method.TenantId=@tenantId)))
      AND 2 = (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry refPair WHERE refPair.RefID=s.SettlementID
        AND refPair.EntryReason=N'settlement' AND refPair.IsVoided=0
        AND refPair.RefType IN(N'EmpBranchSettlement',N'EmpBranchSettlement:source',N'EmpBranchSettlement:dest'))
      AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry sourcePair
        WHERE sourcePair.CashMoveID = outCash.ID AND ISNULL(sourcePair.IsVoided,0) = 0)
      AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry destPair
        WHERE destPair.CashMoveID = cm.ID AND ISNULL(destPair.IsVoided,0) = 0)
  )
  AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpBranchSettlement exactSettlement
    WHERE exactSettlement.DestCashMoveID = cm.ID)`;

/**
 * Treasury presentation proof only. Cash-row amounts are never replaced by ledger amounts.
 * "معادلة" and unproved historical rows remain unnamed by this classifier.
 */
export function professionalCashInProofSql({ hasLedger, hasSettlement, verifiedTipSql }: Options): string {
  return `CASE WHEN cm.invType = N'ايرادات' AND cm.inOut = N'in' AND cm.GrandTolal > 0
      AND ${liveCashMovePredicate('cm')} AND cat.ExpINType = N'ايرادات' AND cat.TenantId = @tenantId
    THEN CASE
      ${hasLedger ? `WHEN 1 < (
        SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry attached WHERE attached.CashMoveID = cm.ID
          AND attached.EntryReason IN (N'employee_funding', N'tip', N'settlement', N'advance_repayment')
          AND ISNULL(attached.IsVoided, 0) = 0
      ) THEN NULL` : ''}
      ${hasLedger && verifiedTipSql ? `WHEN (${verifiedTipSql}) THEN N'employee-tips'` : ''}
      ${hasLedger ? `WHEN (${fundingCredit}) THEN N'employee-funding'` : ''}
      ${hasLedger && hasSettlement ? `WHEN (${employeeCashSettlement}) THEN N'employee-cash-settlements'` : ''}
      WHEN cm.EmpID IS NULL AND ISNULL(cm.IsEmployeePayrollIncome, 0) = 0 AND employeeMap.TxnKind IS NULL
        AND cat.CatName = N'${STORE_OTHER_BUSINESS_INCOME_CATEGORY}' THEN N'other-business-income'
      WHEN cm.EmpID IS NULL AND ISNULL(cm.IsEmployeePayrollIncome, 0) = 0 AND employeeMap.TxnKind IS NULL
        AND cat.CatName = N'${STORE_NON_REVENUE_CASH_IN_CATEGORY}' THEN N'store-non-revenue-cash-in'
      ELSE NULL END
    ELSE NULL END`;
}
