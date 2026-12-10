/**
 * #588: read-only mystery box audit. No application data, identifiers, credentials,
 * or row values in output; only schema metadata and boolean findings.
 * A completed audit is NOT authorization to administer mystery boxes.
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
    throw Error('MYSTERY_AUDIT_UNSAFE_ENV');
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
      throw Error('MYSTERY_AUDIT_WRONG_IDENTITY');
    }

    const columns = await pool.request().query(`
      SELECT OBJECT_NAME(c.object_id) AS tableName, c.name AS columnName,
             TYPE_NAME(c.user_type_id) AS typeName, c.is_nullable AS nullable,
             c.precision, c.scale, c.is_identity AS identityColumn,
             CASE WHEN c.default_object_id=0 THEN 0 ELSE 1 END AS hasDefault
      FROM sys.columns c
      WHERE c.object_id IN (
        OBJECT_ID(N'dbo.TblMysteryBoxReward',N'U'),OBJECT_ID(N'dbo.TblLoyaltyStoreItem',N'U'),
        OBJECT_ID(N'dbo.TblLoyaltyStoreCategory',N'U'),OBJECT_ID(N'dbo.TblLoyaltyTier',N'U'),
        OBJECT_ID(N'dbo.TblClientInventory',N'U'),OBJECT_ID(N'dbo.TblClient',N'U'),
        OBJECT_ID(N'dbo.Tenant',N'U')
      ) AND c.name IN (N'RewardID',N'BoxItemID',N'RewardItemID',N'RewardType',N'RewardValue',
        N'ProbabilityWeight',N'IsActive',N'ItemID',N'ItemType',N'SalonID',N'CategoryID',
        N'ServiceID',N'ProductID',N'MinTierID',N'TierID',N'TierCode',N'ClientID',N'InventoryID',
        N'TenantId',N'Status',N'Code')
      ORDER BY tableName,columnName
    `);
    console.log('MYSTERY_SCHEMA_METADATA', JSON.stringify(columns.recordset));
    const required = {
      TblMysteryBoxReward:['RewardID','BoxItemID','RewardItemID','SalonID','RewardType','RewardValue','ProbabilityWeight','IsActive'],
      TblLoyaltyStoreItem:['ItemID','ItemType','SalonID','CategoryID','ServiceID','ProductID','MinTierID'],
      TblLoyaltyStoreCategory:['CategoryID','SalonID'],
      TblLoyaltyTier:['TierID','TierCode'],
      TblClientInventory:['ItemID','ClientID','Status'],
      TblClient:['ClientID','TenantId'],
      Tenant:['TenantId','Code','Status'],
    };
    if (!Object.entries(required).every(([table,names]) =>
      names.every(name => columns.recordset.some(c=>c.tableName===table && c.columnName===name)))) {
      throw Error('MYSTERY_AUDIT_SCHEMA_INCOMPLETE');
    }
    // Verify the INSERT contract from metadata only. No application statements are executed.
    const insertMetadata = await pool.request().query(`
      SELECT OBJECT_NAME(c.object_id) AS tableName,c.name AS columnName,
        TYPE_NAME(c.user_type_id) AS typeName,c.max_length AS maxLength,
        c.is_nullable AS nullable,c.is_identity AS identityColumn,
        c.is_computed AS computedColumn,c.generated_always_type AS generatedAlways,
        CASE WHEN c.default_object_id=0 THEN 0 ELSE 1 END AS hasDefault
      FROM sys.columns c
      WHERE c.object_id IN (OBJECT_ID(N'dbo.TblLoyaltyStoreItem',N'U'),
        OBJECT_ID(N'dbo.TblMysteryBoxReward',N'U'))
      ORDER BY tableName,columnName
    `);
    const insertColumns = {
      TblLoyaltyStoreItem:['CategoryID','SalonID','Code','NameAr','NameEn','DescriptionAr','DescriptionEn','ItemType','PriceCoins',
        'MinTierID','StockQuantity','UnlimitedStock','IsActive','IsFeatured','SortOrder','CreatedAt','UpdatedAt'],
      TblMysteryBoxReward:['BoxItemID','SalonID','RewardItemID','RewardType','RewardValue',
        'ProbabilityWeight','NameAr','NameEn','IsActive','CreatedAt','UpdatedAt'],
    };
    const absent = [];
    const mandatoryOmitted = [];
    for (const [table,names] of Object.entries(insertColumns)) {
      const rows = insertMetadata.recordset.filter(c => c.tableName===table);
      for (const name of names) if (!rows.some(c => c.columnName===name)) absent.push(table+'.'+name);
      for (const c of rows) {
        if (!names.includes(c.columnName) && !c.nullable && !c.identityColumn &&
            !c.computedColumn && !c.generatedAlways && !c.hasDefault &&
            !['timestamp','rowversion'].includes(c.typeName)) mandatoryOmitted.push(table+'.'+c.columnName);
      }
    }
    const nullableReferences = [['TblLoyaltyStoreItem','SalonID'],['TblLoyaltyStoreItem','MinTierID'],
      ['TblMysteryBoxReward','SalonID'],['TblMysteryBoxReward','RewardItemID']];
    const incompatibleNulls = nullableReferences.filter(([table,name]) =>
      !insertMetadata.recordset.some(c => c.tableName===table && c.columnName===name && c.nullable))
      .map(([table,name]) => table+'.'+name);
    const stockTypes = [['StockQuantity','int'],['UnlimitedStock','bit']];
    const incompatibleStockTypes = stockTypes.filter(([name,type])=>!insertMetadata.recordset.some(c=>
      c.tableName==='TblLoyaltyStoreItem' && c.columnName===name && c.typeName===type)).map(([name])=>name);
    console.log('MYSTERY_INSERT_METADATA_CHECK',JSON.stringify({absent,mandatoryOmitted,incompatibleNulls,incompatibleStockTypes}));
    if(absent.length || mandatoryOmitted.length || incompatibleNulls.length || incompatibleStockTypes.length) {
      throw Error('MYSTERY_INSERT_METADATA_INCOMPATIBLE');
    }
    const references = await pool.request().query(`
      SELECT OBJECT_NAME(fkc.parent_object_id) AS sourceTable,
        COL_NAME(fkc.parent_object_id,fkc.parent_column_id) AS sourceColumn,
        OBJECT_SCHEMA_NAME(fkc.referenced_object_id) AS targetSchema,
        OBJECT_NAME(fkc.referenced_object_id) AS targetTable,
        COL_NAME(fkc.referenced_object_id,fkc.referenced_column_id) AS targetColumn,
        fk.is_disabled AS disabled,fk.is_not_trusted AS notTrusted
      FROM sys.foreign_key_columns fkc
      JOIN sys.foreign_keys fk ON fk.object_id=fkc.constraint_object_id
      WHERE fkc.parent_object_id IN (
        OBJECT_ID(N'dbo.TblMysteryBoxReward',N'U'),OBJECT_ID(N'dbo.TblClientInventory',N'U'))
        OR fkc.referenced_object_id=OBJECT_ID(N'dbo.TblMysteryBoxReward',N'U')
      ORDER BY sourceTable,sourceColumn,targetTable,targetColumn
    `);
    console.log('MYSTERY_REFERENCE_METADATA', JSON.stringify(references.recordset));
    const findings = await pool.request().query(`
      SELECT
        CASE WHEN (SELECT COUNT_BIG(*) FROM dbo.Tenant WHERE Code=N'CASHER_BOOT' AND Status=N'active')=1 THEN 1 ELSE 0 END AS uniqueActiveBootstrap,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreItem WHERE ItemType=N'MYSTERY_BOX') THEN 1 ELSE 0 END AS hasBoxes,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreItem WHERE ItemType=N'MYSTERY_BOX' AND (SalonID IS NOT NULL OR ServiceID IS NOT NULL OR ProductID IS NOT NULL)) THEN 1 ELSE 0 END AS hasUnsupportedBoxes,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblMysteryBoxReward WHERE SalonID IS NOT NULL) THEN 1 ELSE 0 END AS hasScopedRewards,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblMysteryBoxReward r LEFT JOIN dbo.TblLoyaltyStoreItem i ON i.ItemID=r.BoxItemID
          WHERE i.ItemID IS NULL OR i.ItemType<>N'MYSTERY_BOX' OR i.SalonID IS NOT NULL) THEN 1 ELSE 0 END AS hasInvalidBoxReference,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblMysteryBoxReward r LEFT JOIN dbo.TblLoyaltyStoreItem i ON i.ItemID=r.RewardItemID
          WHERE r.RewardItemID IS NOT NULL AND (i.ItemID IS NULL OR i.SalonID IS NOT NULL)) THEN 1 ELSE 0 END AS hasInvalidRewardItem,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblMysteryBoxReward WHERE RewardItemID IS NOT NULL OR RewardType<>N'COINS') THEN 1 ELSE 0 END AS hasNonCoinsOrLinkedRewards,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblMysteryBoxReward WHERE IsActive=1 AND
          (ProbabilityWeight IS NULL OR ProbabilityWeight<=0 OR ProbabilityWeight>100 OR RewardValue IS NULL OR RewardValue<0))
          THEN 1 ELSE 0 END AS hasInvalidActiveWeightOrValue,
        CASE WHEN EXISTS (SELECT BoxItemID FROM dbo.TblMysteryBoxReward WHERE IsActive=1 GROUP BY BoxItemID HAVING SUM(CONVERT(decimal(28,4),ProbabilityWeight))<>100)
          THEN 1 ELSE 0 END AS hasNon100ActiveWeight,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblLoyaltyStoreItem i WHERE i.ItemType=N'MYSTERY_BOX' AND i.IsActive=1 AND
          NOT EXISTS (SELECT 1 FROM dbo.TblMysteryBoxReward r WHERE r.BoxItemID=i.ItemID AND r.IsActive=1))
          THEN 1 ELSE 0 END AS hasActiveBoxWithoutRewards,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblClientInventory ci JOIN dbo.TblLoyaltyStoreItem i ON i.ItemID=ci.ItemID
          LEFT JOIN dbo.TblClient c ON c.ClientID=ci.ClientID
          LEFT JOIN dbo.Tenant t ON t.TenantId=c.TenantId AND t.Code=N'CASHER_BOOT' AND t.Status=N'active'
          WHERE i.ItemType=N'MYSTERY_BOX' AND t.TenantId IS NULL) THEN 1 ELSE 0 END AS hasNonOwnerOrUnmappedInventory
    `);
    const f=findings.recordset[0];
    if (!f || !Object.values(f).every(v=>v===0||v===1)) throw Error('MYSTERY_INVALID_FINDINGS');
    console.log('MYSTERY_OWNERSHIP_FINDINGS',JSON.stringify(f));
    if(f.uniqueActiveBootstrap!==1) throw Error('MYSTERY_BOOTSTRAP_NOT_PROVEN');
    console.log('MYSTERY_READ_ONLY_AUDIT_COMPLETE; OWNERSHIP AND FINANCIAL POLICY REVIEW REQUIRED');
  } finally {
    await pool.close();
  }
}

main().catch(() => {
  // Do not emit driver messages: they can contain connection or data details.
  console.error('MYSTERY_READ_ONLY_AUDIT_FAILED; see preceding metadata/boolean findings');
  process.exitCode = 1;
});
