import 'server-only';
import type { ConnectionPool, Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { requireMasterDataTenantId } from '@/platform/masterData/tenantScope';
import { CLEARING_METHOD_NAME, SPLIT_EXPENSE_CAT_NAME, SPLIT_INCOME_CAT_NAME, type SplitPaymentConfig } from '@/lib/clearingMethod';

/** Candidate for future reviewed tenant-aware writer/readers. NOT wired to production.
 * Caller must pass a verified tenant from its authenticated or worker context, never a
 * tenant ID from request input. A writer passes its own transaction. Missing or invalid
 * configuration must fail closed; never read the global legacy settings as a fallback.
 */
export const tenantSplitPaymentConfigDraftSql = `
SELECT c.ClearingPaymentMethodId, c.ExpenseCategoryId, c.IncomeCategoryId
FROM dbo.TenantSplitPaymentConfig c WITH (HOLDLOCK)
JOIN dbo.Tenant t WITH (HOLDLOCK) ON t.TenantId=c.TenantId AND t.Status=N'active'
JOIN dbo.TblPaymentMethods pm WITH (HOLDLOCK)
  ON pm.TenantId=c.TenantId AND pm.PaymentID=c.ClearingPaymentMethodId
  AND pm.PaymentMethod=@clearingName
JOIN dbo.TblExpINCat expense WITH (HOLDLOCK)
  ON expense.TenantId=c.TenantId AND expense.ExpINID=c.ExpenseCategoryId
  AND expense.CatName=@expenseName AND expense.ExpINType=N'مصروفات'
JOIN dbo.TblExpINCat income WITH (HOLDLOCK)
  ON income.TenantId=c.TenantId AND income.ExpINID=c.IncomeCategoryId
  AND income.CatName=@incomeName AND income.ExpINType=N'ايرادات'
WHERE c.TenantId=@tenantId;
`;
type ConfigRow = { ClearingPaymentMethodId: number; ExpenseCategoryId: number; IncomeCategoryId: number };
export function unpackTenantSplitPaymentConfigDraft(rows: readonly ConfigRow[]): SplitPaymentConfig {
  if (rows.length !== 1) throw new Error('TENANT_SPLIT_PAYMENT_CONFIG_UNAVAILABLE');
  const row=rows[0];
  const ids=[row.ClearingPaymentMethodId,row.ExpenseCategoryId,row.IncomeCategoryId];
  if (!ids.every(id=>Number.isSafeInteger(id)&&id>0&&id<=2147483647) || row.ExpenseCategoryId===row.IncomeCategoryId) {
    throw new Error('TENANT_SPLIT_PAYMENT_CONFIG_UNAVAILABLE');
  }
  return {clearingMethodId:row.ClearingPaymentMethodId,expenseCatId:row.ExpenseCategoryId,incomeCatId:row.IncomeCategoryId};
}
export async function readTenantSplitPaymentConfigDraft(executor: ConnectionPool | Transaction, verifiedTenantId: string): Promise<SplitPaymentConfig> {
  const tenantId=requireMasterDataTenantId(verifiedTenantId,'tenant split payment');
  const result=await new sql.Request(executor)
    .input('tenantId',sql.UniqueIdentifier,tenantId)
    .input('clearingName',sql.NVarChar(200),CLEARING_METHOD_NAME)
    .input('expenseName',sql.NVarChar(200),SPLIT_EXPENSE_CAT_NAME)
    .input('incomeName',sql.NVarChar(200),SPLIT_INCOME_CAT_NAME)
    .query<ConfigRow>(tenantSplitPaymentConfigDraftSql);
  return unpackTenantSplitPaymentConfigDraft(result.recordset);
}
