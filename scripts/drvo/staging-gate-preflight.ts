#!/usr/bin/env npx tsx
/**
 * GitHub Actions only: read-only DRVO staging identity / migration / cleanup checks.
 * The workflow owns the SSH tunnel. This code never reads production env files.
 * Never use prod credentials; refuses any DB/login other than last132_agent/drvo_agent.
 *
 * Usage: npx tsx scripts/drvo/staging-gate-preflight.ts identity|migration9|cleanup|cut-club-ledger|referral-ledger-renumber
 *
 * referral-ledger-renumber is the one staging ledger write here: it moves the unified referral
 * set's ledger rows from 030-038 to 040-048 (the ids production now leaves free), only when
 * every row matches the manifest key and checksum, inside one serializable transaction.
 */
import sql from 'mssql';
import path from 'node:path';
import {checksumFile} from './checksum';
import {DRVO_MIGRATIONS,assertDrvoMigrationManifestValid} from './migrations/index';

const DB_NAME = 'last132_agent';
const DB_LOGIN = 'drvo_agent';
const MIGRATION_9_SHA = 'a711f08b6e4ff2954611145120ed6d26634e55d0c67a9ecbc35bc3b792f96427';

type Action = 'identity' | 'migration9' | 'cleanup' | 'cut-club-ledger' | 'cut-club-financial-ready' | 'referral-ledger-renumber';
const accepted = ['identity', 'migration9', 'cleanup', 'cut-club-ledger', 'cut-club-financial-ready', 'referral-ledger-renumber'] as const;

async function main(): Promise<void> {
  const action = process.argv[2] as Action;
  if (!accepted.includes(action)) throw new Error('Unsupported preflight action');
  const password = process.env.DRVO_STAGING_DB_PASSWORD;
  if (!password) throw new Error('Missing DRVO_STAGING_DB_PASSWORD');

  const pool = new sql.ConnectionPool({
    server: '127.0.0.1',
    port: 14330,
    database: DB_NAME,
    user: DB_LOGIN,
    password,
    options: { encrypt: false, trustServerCertificate: true, enableArithAbort: true },
    connectionTimeout: 15000,
    requestTimeout: 60000,
  });

  try {
    await pool.connect();
    const result = await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
    const row = result.recordset[0] as { db?: string; login?: string } | undefined;
    if (row?.db !== DB_NAME || String(row?.login ?? '').toLowerCase() !== DB_LOGIN) {
      throw new Error('Refusing unexpected staging database or SQL login');
    }
    console.log('DB identity:', row.db, '/', row.login);
    if (action === 'identity') return;

    if (action === 'referral-ledger-renumber') {
      // Staging metadata only: no schema, customer, balance or invoice row is touched.
      const moved = DRVO_MIGRATIONS.filter(m => m.migrationId >= 40 && m.migrationId <= 48);
      if (moved.length !== 9 || moved.some((m, i) => m.migrationId !== 40 + i))
        throw Error('REFERRAL_RENUMBER_MANIFEST_UNEXPECTED');
      const tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try {
        const read = async () => (await new sql.Request(tx).query(`SELECT MigrationId,MigrationKey,Checksum
          FROM dbo.DrvoSchemaMigration WITH (UPDLOCK,HOLDLOCK) WHERE MigrationId BETWEEN 30 AND 48`))
          .recordset as {MigrationId:number;MigrationKey:string;Checksum:string}[];
        const before = await read();
        for (const row of before) console.log('LEDGER_BEFORE', JSON.stringify({id: row.MigrationId, key: row.MigrationKey}));
        const at = (id: number) => before.filter(r => Number(r.MigrationId) === id);
        const alreadyMoved = moved.every(m => at(m.migrationId).length === 1 && at(m.migrationId)[0].MigrationKey === m.migrationKey &&
          String(at(m.migrationId)[0].Checksum).toLowerCase() === m.checksum.toLowerCase());
        if (alreadyMoved && !before.some(r => Number(r.MigrationId) <= 38 && moved.some(m => m.migrationKey === r.MigrationKey))) {
          await tx.commit();
          console.log('REFERRAL_LEDGER_RENUMBER: already at 040-048, nothing changed');
          return;
        }
        for (const m of moved) {
          const old = at(m.migrationId - 10);
          if (old.length !== 1 || old[0].MigrationKey !== m.migrationKey ||
              String(old[0].Checksum).toLowerCase() !== m.checksum.toLowerCase() || at(m.migrationId).length !== 0)
            throw Error('REFERRAL_RENUMBER_LEDGER_UNEXPECTED:' + m.migrationKey);
        }
        let changed = 0;
        for (const m of moved) {
          const r = await new sql.Request(tx).input('oldId', sql.Int, m.migrationId - 10).input('newId', sql.Int, m.migrationId)
            .input('key', sql.NVarChar(150), m.migrationKey)
            .query('UPDATE dbo.DrvoSchemaMigration SET MigrationId=@newId WHERE MigrationId=@oldId AND MigrationKey=@key');
          changed += r.rowsAffected[0] ?? 0;
        }
        if (changed !== 9) throw Error('REFERRAL_RENUMBER_ROWCOUNT:' + changed);
        const after = await read();
        for (const m of moved) {
          const rows = after.filter(r => r.MigrationKey === m.migrationKey);
          if (rows.length !== 1 || Number(rows[0].MigrationId) !== m.migrationId) throw Error('REFERRAL_RENUMBER_VERIFY:' + m.migrationKey);
        }
        await tx.commit();
        for (const row of after) console.log('LEDGER_AFTER', JSON.stringify({id: row.MigrationId, key: row.MigrationKey}));
        console.log('REFERRAL_LEDGER_RENUMBER: moved 9 rows from 030-038 to 040-048');
        return;
      } catch (error) {
        await tx.rollback().catch(() => undefined);
        throw error;
      }
    }

    if (action === 'cut-club-ledger'||action==='cut-club-financial-ready') {
      // Read only. No schema, customer, balance, credentials or transaction data.
      const ledger=await pool.request().query(`SELECT MigrationId,MigrationKey,Checksum,AppCommitSha
        FROM dbo.DrvoSchemaMigration WHERE MigrationId>=23 ORDER BY MigrationId`);
      for(const row of ledger.recordset){
        if(!Number.isSafeInteger(Number(row.MigrationId))||!/^[a-z0-9-]{1,150}$/.test(String(row.MigrationKey))||
           !/^[a-f0-9]{64}$/i.test(String(row.Checksum))||
           (row.AppCommitSha!==null&&!/^[a-f0-9]{7,64}$/i.test(String(row.AppCommitSha))))
          throw Error('Unexpected migration ledger format; operator review required');
        console.log('MIGRATION_LEDGER',JSON.stringify(row));
      }
      const schema=await pool.request().query(`SELECT
        CASE WHEN OBJECT_ID(N'dbo.PartnerOverrideMonth',N'U') IS NOT NULL
          AND OBJECT_ID(N'dbo.PartnerOverrideAudit',N'U') IS NOT NULL
          AND OBJECT_ID(N'dbo.PartnerOverrideCutover',N'U') IS NOT NULL THEN 1 ELSE 0 END AS PartnerTables,
        CASE WHEN COL_LENGTH(N'dbo.CutClubMemberAccount',N'AccessStatus') IS NOT NULL
          AND OBJECT_ID(N'dbo.CutClubMemberAccessAudit',N'U') IS NOT NULL THEN 1 ELSE 0 END AS ModerationSchema,
        CASE WHEN OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NOT NULL
          AND COL_LENGTH(N'dbo.CutClubRewardCommand',N'PurchaseAccountId') IS NOT NULL
          AND OBJECT_ID(N'dbo.CutClubRewardIntent',N'U') IS NOT NULL THEN 1 ELSE 0 END AS RewardPurchaseSchema,
        CASE WHEN OBJECT_ID(N'dbo.CutClubVoucherInvoiceClaim',N'U') IS NOT NULL THEN 1 ELSE 0 END AS VoucherClaimSchema,
        CASE WHEN OBJECT_ID(N'dbo.ReferralProgramDraftVersion',N'U') IS NOT NULL THEN 1 ELSE 0 END AS ReferralDraftSchema,
        CASE WHEN OBJECT_ID(N'dbo.ReferralProgramLifecycleEvent',N'U') IS NOT NULL THEN 1 ELSE 0 END AS ReferralLifecycleSchema,
        CASE WHEN OBJECT_ID(N'dbo.ReferralProgramAllocation',N'U') IS NOT NULL THEN 1 ELSE 0 END AS ReferralAllocationSchema,
        CASE WHEN COL_LENGTH(N'dbo.TblReferralDiscountVoucher',N'AllocationClaimID') IS NOT NULL THEN 1 ELSE 0 END AS ReferralVoucherSchema,
        CASE WHEN OBJECT_ID(N'dbo.ReferralProgramCreditSpend',N'U') IS NOT NULL THEN 1 ELSE 0 END AS ReferralCreditSchema,
        CASE WHEN OBJECT_ID(N'dbo.ReferralProgramCreditRestoration',N'U') IS NOT NULL THEN 1 ELSE 0 END AS ReferralRestorationSchema`);
      console.log('STAGING_SCHEMA_READINESS',JSON.stringify(schema.recordset[0]));
      // Reconcile the actual recorded identities before any DDL. These two
      // immutable checksums are from the reviewed staging ledger, not invented.
      const expected=[{id:40,key:'partners-financial-overrides',folder:'040-partners-overrides',sum:'446f96db120b3afb66cc764435ec99686b05ca97e6328fb11213b3a143d13ce7'},
        {id:41,key:'pos-sale-invoice-history',folder:'041-pos-sale-invoice-history',sum:'497c1488df7f0f0532f2e2deedd935bfe116033a5ecefca8b83a08e2618dc90f'}];
      for(const m of expected){
        const rows=ledger.recordset.filter(row=>Number(row.MigrationId)===m.id||row.MigrationKey===m.key);
        if(rows.length!==1||Number(rows[0].MigrationId)!==m.id||rows[0].MigrationKey!==m.key||
           String(rows[0].Checksum)!==m.sum||checksumFile(path.join(process.cwd(),'db/drvo-migrations',m.folder,'schema.sql'))!==m.sum)
          throw Error('CUT_CLUB_EXISTING_MIGRATION_IDENTITY_MISMATCH:'+m.id);
      }
      // Compare every later applied row with the actual candidate manifest.
      // Future unknown identities remain a hard stop, not a broad allowlist.
      assertDrvoMigrationManifestValid();
      const applied=ledger.recordset.filter(row=>Number(row.MigrationId)>=42);
      const seen=new Set<number>();
      for(const row of applied){
        const id=Number(row.MigrationId);
        const definition=DRVO_MIGRATIONS.find(m=>m.migrationId===id);
        if(!definition||seen.has(id)||definition.migrationKey!==row.MigrationKey||
           definition.checksum!==String(row.Checksum))
          throw Error('CUT_CLUB_MIGRATION_RECONCILIATION_REQUIRED: unexpected later ledger identity '+id);
        seen.add(id);
      }
      const checks=[
        {id:42,key:'cut-club-member-moderation',field:'ModerationSchema',sum:'55eb07664cdb212d6b5f5d68eafb02b8b0c4dbe33a3812205cc94a8838caa5e4'},
        {id:43,key:'referral-program-drafts',field:'ReferralDraftSchema',sum:'1f7b9b82c437314b504c46460a7527219e204e52d46926f7a20e565e843c33da'},
        {id:44,key:'referral-program-lifecycle',field:'ReferralLifecycleSchema',sum:'43551bda207a14805a1a4a6f9882fc5ec27eb3dd256030629060b884b9392486'},
      ] as const;
      if(schema.recordset[0]?.PartnerTables!==1)throw Error('CUT_CLUB_PARTNER_SCHEMA_MISSING');
      for(const item of checks){
        const def=DRVO_MIGRATIONS.find(m=>m.migrationId===item.id);
        if(!def||def.migrationKey!==item.key||def.checksum!==item.sum||
          ledger.recordset.some(row=>row.MigrationKey===item.key&&Number(row.MigrationId)!==item.id)||
          Number(schema.recordset[0]?.[item.field])!==(seen.has(item.id)?1:0))
          throw Error('CUT_CLUB_MIGRATION_RECONCILIATION_REQUIRED: schema/identity mismatch '+item.id);
        if(seen.has(item.id)){
          const verified=await def.verify({pool} as Parameters<typeof def.verify>[0]);
          if(!verified.ok)throw Error('CUT_CLUB_MIGRATION_SCHEMA_VERIFY_FAILED:'+item.id);
        }
      }
      // Check the immutable later schema even when a prior ledger check passed.
      // Ledger identity alone is not proof that constraints and indexes exist.
      const financialChecks=[
        {id:45,key:'referral-program-allocation',field:'ReferralAllocationSchema'},
        {id:46,key:'referral-program-vouchers',field:'ReferralVoucherSchema'},
        {id:47,key:'referral-program-credit',field:'ReferralCreditSchema'},
        {id:48,key:'referral-credit-restoration',field:'ReferralRestorationSchema'},
      ] as const;
      for(const item of financialChecks){
        const def=DRVO_MIGRATIONS.find(m=>m.migrationId===item.id);
        const present=schema.recordset[0]?.[item.field];
        if(!def||def.migrationKey!==item.key||(present!==0&&present!==1)||
           Number(present)!==(seen.has(item.id)?1:0))
          throw Error('REFERRAL_FINANCIAL_SCHEMA_LEDGER_MISMATCH:'+item.id);
        if(seen.has(item.id)){
          if(!seen.has(item.id-1))throw Error('REFERRAL_FINANCIAL_DEPENDENCY_MISSING:'+item.id);
          const verified=await def.verify({pool} as Parameters<typeof def.verify>[0]);
          if(!verified.ok)throw Error('REFERRAL_FINANCIAL_SCHEMA_VERIFY_FAILED:'+item.id);
        }
      }
      console.log('REFERRAL_FINANCIAL_SCHEMA',JSON.stringify({status:financialChecks.every(m=>seen.has(m.id))?'METADATA_READY_FOR_REVIEW':'PENDING_MIGRATIONS',pending:financialChecks.filter(m=>!seen.has(m.id)).map(m=>m.id),activationAuthorized:false}));
      if(action==='cut-club-financial-ready'&&[42,43,44,45,46,47,48].some(id=>!seen.has(id)))throw Error('REFERRAL_FINANCIAL_STAGING_SCHEMA_NOT_READY');
      console.log('CUT CLUB migration identity preflight PASS: 030/031 preserved; 032 '+(seen.has(32)?'already applied':'pending')+'; 033 '+(seen.has(33)?'already applied':'pending')+'; 034 '+(seen.has(34)?'already applied':'pending'));
      return;
    }

    if (action === 'migration9') {
      const r = await pool.request().query(
        'SELECT MigrationId, MigrationKey, Checksum, AppCommitSha ' +
        'FROM dbo.DrvoSchemaMigration WHERE MigrationId = 9'
      );
      if (r.recordset.length !== 1) throw new Error('Migration 9 ledger row missing');
      const m = r.recordset[0] as {
        MigrationKey: string; Checksum: string; AppCommitSha: string | null;
      };
      if (m.MigrationKey !== 'commercial-subscription-tenant-apps') {
        throw new Error('Unexpected migration key');
      }
      if (String(m.Checksum).toLowerCase() !== MIGRATION_9_SHA) {
        throw new Error('Migration 9 checksum mismatch');
      }
      console.log('Migration 9:', m.MigrationKey, m.Checksum, m.AppCommitSha);
      return;
    }

    const syntheticTenants = await pool.request().query(
      'SELECT COUNT(*) AS cnt FROM dbo.Tenant ' +
      "WHERE Code LIKE N'DRVO011[_]%' OR Code LIKE N'DRVO012[_]%'"
    );
    const count = Number(syntheticTenants.recordset[0]?.cnt);
    console.log('Synthetic tenant residue:', count);
    if (count !== 0) throw new Error('Synthetic DRVO011/DRVO012 tenant residue remains');

    const orphanChecks = [
      ['TenantSubscription', 'TenantId'],
      ['TenantIndustryPack', 'TenantId'],
      ['TenantAppEntitlement', 'TenantId'],
      ['PlatformOutbox', 'TenantId'],
    ] as const;
    for (const [table, column] of orphanChecks) {
      const q = 'SELECT COUNT(*) AS cnt FROM dbo.[' + table + '] x ' +
        'WHERE NOT EXISTS (SELECT 1 FROM dbo.Tenant t WHERE t.TenantId = x.[' + column + '])';
      const r = await pool.request().query(q);
      const orphans = Number(r.recordset[0]?.cnt);
      console.log(table, 'orphan rows:', orphans);
      if (orphans !== 0) throw new Error(table + ' has orphan rows');
    }
    console.log('DRVO staging cleanup proof: PASS');
  } finally {
    if (pool.connected) await pool.close();
  }
}

main().catch(error => {
  console.error('DRVO staging preflight:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
