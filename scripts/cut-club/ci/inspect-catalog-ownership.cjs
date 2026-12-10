/**
 * #567: read-only ownership audit. No application data, identifiers, credentials,
 * or row values in output; only schema metadata and boolean findings.
 * A completed audit is NOT authorization to administer the catalog.
 */
'use strict';
const sql = require('mssql');

function configuration(env) {
  if (env.CI !== 'true' || env.CUT_CLUB_STAGING_READ_ONLY !== '1' ||
      env.CUT_CLUB_STAGING_HOST !== '127.0.0.1' ||
      env.CUT_CLUB_STAGING_PORT !== '14330' ||
      env.CUT_CLUB_STAGING_DATABASE !== 'last132_agent' ||
      env.CUT_CLUB_STAGING_USER !== 'drvo_agent' ||
      !env.CUT_CLUB_STAGING_PASSWORD || env.DB_SERVER || env.CLOUD_DB_SERVER) {
    throw Error('CATALOG_AUDIT_UNSAFE_ENV');
  }
  return {
    server: '127.0.0.1', port: 14330, database: 'last132_agent',
    user: 'drvo_agent', password: env.CUT_CLUB_STAGING_PASSWORD,
    options: { encrypt: false, trustServerCertificate: true },
    connectionTimeout: 10000, requestTimeout: 15000,
    pool: { max: 1, min: 0, idleTimeoutMillis: 5000 },
  };
}

async function main() {
  const pool = new sql.ConnectionPool(configuration(process.env));
  try {
    await pool.connect();
    const identity = await pool.request().query(
      'SELECT DB_NAME() AS db, SUSER_SNAME() AS login'
    );
    if (identity.recordset.length !== 1 ||
        identity.recordset[0].db !== 'last132_agent' ||
        identity.recordset[0].login !== 'drvo_agent') {
      throw Error('CATALOG_AUDIT_WRONG_IDENTITY');
    }

    const columns = await pool.request().query(`
      SELECT OBJECT_NAME(c.object_id) AS tableName, c.name AS columnName,
             TYPE_NAME(c.user_type_id) AS typeName, c.is_nullable AS nullable,
             CASE WHEN c.default_object_id = 0 THEN 0 ELSE 1 END AS hasDefault
      FROM sys.columns c
      WHERE c.object_id IN (
        OBJECT_ID(N'dbo.TblLoyaltyStoreItem', N'U'),
        OBJECT_ID(N'dbo.TblLoyaltyStoreCategory', N'U'),
        OBJECT_ID(N'dbo.TblLoyaltyTier', N'U'),
        OBJECT_ID(N'dbo.Tenant', N'U')
      )
      AND c.name IN (N'ItemID',N'CategoryID',N'SalonID',N'TenantId',
        N'ServiceID',N'ProductID',N'MinTierID',N'TierID',N'TierCode',N'Code',N'Status')
      ORDER BY tableName, columnName
    `);
    console.log('CATALOG_SCHEMA_METADATA', JSON.stringify(columns.recordset));
    const required = {
      TblLoyaltyStoreItem: ['ItemID','CategoryID','SalonID','ServiceID','ProductID','MinTierID'],
      TblLoyaltyStoreCategory: ['CategoryID','SalonID'],
      TblLoyaltyTier: ['TierID','TierCode'],
      Tenant: ['TenantId','Code','Status'],
    };
    if (!Object.entries(required).every(([table, names]) =>
      names.every(name => columns.recordset.some(c => c.tableName === table && c.columnName === name)))) {
      throw Error('CATALOG_AUDIT_SCHEMA_INCOMPLETE');
    }

    const references = await pool.request().query(`
      SELECT OBJECT_NAME(fkc.parent_object_id) AS sourceTable,
             COL_NAME(fkc.parent_object_id, fkc.parent_column_id) AS sourceColumn,
             OBJECT_SCHEMA_NAME(fkc.referenced_object_id) AS targetSchema,
             OBJECT_NAME(fkc.referenced_object_id) AS targetTable,
             COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) AS targetColumn,
             fk.is_disabled AS disabled, fk.is_not_trusted AS notTrusted
      FROM sys.foreign_key_columns fkc
      JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
      WHERE fkc.parent_object_id IN (
        OBJECT_ID(N'dbo.TblLoyaltyStoreItem', N'U'),
        OBJECT_ID(N'dbo.TblLoyaltyStoreCategory', N'U'),
        OBJECT_ID(N'dbo.TblLoyaltyTier', N'U')
      )
      ORDER BY sourceTable, sourceColumn, targetTable, targetColumn
    `);
    console.log('CATALOG_REFERENCE_METADATA', JSON.stringify(references.recordset));

    const findings = await pool.request().query(`
      SELECT
        CASE WHEN (SELECT COUNT_BIG(*) FROM dbo.Tenant
          WHERE Code = N'CASHER_BOOT' AND Status = N'active' AND TenantId IS NOT NULL) = 1
          THEN 1 ELSE 0 END AS uniqueActiveBootstrap,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreItem WHERE SalonID IS NOT NULL)
          THEN 1 ELSE 0 END AS hasScopedItems,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreCategory WHERE SalonID IS NOT NULL)
          THEN 1 ELSE 0 END AS hasScopedCategories,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreItem i
          LEFT JOIN dbo.TblLoyaltyStoreCategory c ON c.CategoryID=i.CategoryID
          WHERE c.CategoryID IS NULL OR
            (i.SalonID IS NULL AND c.SalonID IS NOT NULL))
          THEN 1 ELSE 0 END AS hasMissingOrNonGlobalCategory,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreItem WHERE ServiceID IS NOT NULL)
          THEN 1 ELSE 0 END AS hasServiceReferences,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreItem WHERE ProductID IS NOT NULL)
          THEN 1 ELSE 0 END AS hasProductReferences,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreItem i
          LEFT JOIN dbo.TblLoyaltyTier t ON t.TierID=i.MinTierID
          WHERE i.MinTierID IS NOT NULL AND t.TierID IS NULL)
          THEN 1 ELSE 0 END AS hasMissingTierReference,
        CASE WHEN EXISTS (SELECT TierCode FROM dbo.TblLoyaltyTier
          GROUP BY TierCode HAVING COUNT_BIG(*) > 1)
          THEN 1 ELSE 0 END AS hasAmbiguousTierCodes
    `);
    const f = findings.recordset[0];
    if (!f || !Object.values(f).every(v => v === 0 || v === 1)) {
      throw Error('CATALOG_AUDIT_INVALID_FINDINGS');
    }
    console.log('CATALOG_OWNERSHIP_FINDINGS', JSON.stringify(f));
    if (f.uniqueActiveBootstrap !== 1 || f.hasScopedItems || f.hasScopedCategories ||
        f.hasMissingOrNonGlobalCategory || f.hasMissingTierReference || f.hasAmbiguousTierCodes) {
      throw Error('CATALOG_GLOBAL_ONLY_POLICY_NOT_PROVEN');
    }
    console.log('CATALOG_READ_ONLY_AUDIT_COMPLETE; REFERENCE OWNERSHIP AND WRITE GUARDS STILL REQUIRE REVIEW');
  } finally {
    await pool.close();
  }
}

main().catch(() => {
  // Do not emit driver messages: they can contain connection or data details.
  console.error('CATALOG_READ_ONLY_AUDIT_FAILED; see preceding metadata/boolean findings');
  process.exitCode = 1;
});
