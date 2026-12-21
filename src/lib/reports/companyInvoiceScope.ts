import { isInternalPaymentTransferSql } from '@/lib/treasury/internalPaymentTransferSql';

/**
 * Company reporting phase 1. The original sale type, payment and inventory
 * records remain untouched. Only proven all-product invoices are excluded.
 * Mixed, empty and unrecognized invoices keep their existing treatment.
 * The date boundary is the persisted invoice date, not the receipt date.
 */
export const COMPANY_PRODUCT_SEPARATION_START = '20261201' as const;

type HeaderAlias = 'h' | 'productHead';

/** A positive classification for every line, including unassigned retail lines. */
export function productOnlyInvoiceSql(h: HeaderAlias = 'h'): string {
  return `(
    EXISTS (
      SELECT 1 FROM dbo.TblinvServDetail productLine
      WHERE productLine.invID = ${h}.invID AND productLine.invType = ${h}.invType
    )
    AND NOT EXISTS (
      SELECT 1 FROM dbo.TblinvServDetail productLine
      WHERE productLine.invID = ${h}.invID AND productLine.invType = ${h}.invType
        AND NOT (
          LOWER(LTRIM(RTRIM(ISNULL(productLine.ProType, N'')))) IN (N'pro', N'product')
          OR (
            LTRIM(RTRIM(ISNULL(productLine.ProType, N''))) = N''
            AND EXISTS (
              SELECT 1 FROM dbo.TblPro productCatalog
              LEFT JOIN dbo.TblCat productCategory
                ON productCategory.CatID = productCatalog.CatID
                AND productCategory.TenantId = productCatalog.TenantId
              WHERE productCatalog.ProID = productLine.ProID
                AND EXISTS (
                  SELECT 1 FROM dbo.Location productLocation
                  WHERE productLocation.LegacyBranchId = ${h}.BranchID
                    AND productLocation.TenantId = productCatalog.TenantId
                )
                AND (
                  LOWER(LTRIM(RTRIM(ISNULL(productCatalog.ProType, N'')))) IN (N'pro', N'product')
                  OR LOWER(LTRIM(RTRIM(ISNULL(productCategory.CatType, N'')))) = N'pro'
                )
            )
          )
        )
    )
  )`;
}

export function companyInvoicePredicate(h: HeaderAlias = 'h'): string {
  return `(${h}.invDate < CONVERT(date, '${COMPANY_PRODUCT_SEPARATION_START}', 112)
    OR NOT ${productOnlyInvoiceSql(h)})`;
}

/** Same December-and-later cohort excluded by companyInvoicePredicate. */
export function separatedProductInvoiceSql(h: HeaderAlias = 'h'): string {
  return `NOT ${companyInvoicePredicate(h)}`;
}

/** Only for company reports, never for the operational treasury or cash drawer. */
export function companyCashMovePredicate(): string {
  return `(NOT ${isInternalPaymentTransferSql()} AND NOT EXISTS (
    SELECT 1 FROM dbo.TblinvServHead productHead
    WHERE productHead.BranchID = cm.BranchID
      AND ${separatedProductInvoiceSql('productHead')}
      AND (
        (productHead.invID = cm.invID AND productHead.invType = cm.invType
          AND cm.invType IN (N'مبيعات', N'مبيعات بالكارت'))
        OR (
          -- Legacy clearing transfers have separate IDs. Require the configured
          -- transfer category and exact generated note, not arbitrary note text.
          productHead.invType = N'مبيعات'
          AND EXISTS (
            SELECT 1 FROM dbo.TblSettingValues splitSetting
            WHERE splitSetting.Value = cm.ExpINID
              AND ((cm.invType = N'ايرادات' AND cm.inOut = N'in' AND splitSetting.Name = N'SplitIncomeCatID')
                OR (cm.invType = N'مصروفات' AND cm.inOut = N'out' AND splitSetting.Name = N'SplitExpenseCatID'))
          )
          AND (
            (CAST(cm.invDate AS date) >= CAST(productHead.invDate AS date)
              AND cm.Notes LIKE CONCAT(N'تسوية فاتورة ', productHead.invID, N' - حساب التسوية إلى %'))
            OR cm.Notes = CONCAT(N'إلغاء فاتورة ', productHead.invID, N' - عكس تسوية الدفع المختلط')
          )
        )
      )
  ))`;
}
