import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import tediousSql from "mssql";
import {InvoiceAllocatorBusyError} from "./sales/sqlDeadlockRetry";

/** Live-bound driver. Swapped to msnodesqlv8 when using Windows auth so .input() types match the pool. */
export let sql: typeof tediousSql = tediousSql;

const RETRY_MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 3000;

async function assertStagingDbSafetyFence(
  pool: sql.ConnectionPool,
  target: DbTarget,
): Promise<void> {
  const rawEnforce = String(process.env.STAGING_SAFETY_ENFORCE || '')
    .trim()
    .toLowerCase();
  const enforce = rawEnforce === '1' || rawEnforce === 'true';
  if (!enforce) return;

  const expected = String(process.env.STAGING_SAFETY_DB_NAME || '').trim();
  if (!expected) {
    const err = new Error(
      '[staging-safety] STAGING_SAFETY_DB_NAME must be set when STAGING_SAFETY_ENFORCE is enabled',
    );
    (err as any).code = 'STAGING_SAFETY';
    try {
      await pool.close();
    } catch {
      /* best effort */
    }
    throw err;
  }

  const res = await pool.request().query('SELECT DB_NAME() AS name;');
  const actual = String(res.recordset?.[0]?.name ?? '').trim();
  if (actual !== expected) {
    const err = new Error(
      `[staging-safety] Refusing DB usage (target=${target}): DB_NAME()=${actual || '(empty)'} expected ${expected}`,
    );
    (err as any).code = 'STAGING_SAFETY';
    try {
      await pool.close();
    } catch {
      /* best effort */
    }
    throw err;
  }
}

// Database target type
export type DbTarget = "local" | "cloud";

function envFlag(name: string): boolean {
  const v = String(process.env[name] || "")
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

function dbClassIsLocalLike(): boolean {
  const c = String(process.env.HAWAI_DB_CLASS || process.env.BOOKING_V2_DB_CLASS || "")
    .trim()
    .toLowerCase();
  return c === "local" || c === "isolated" || c === "test" || c === "dev";
}

/**
 * Windows Auth via msnodesqlv8 (ODBC Driver 17).
 * Used for isolated local SQL Express when SQL auth is unavailable.
 */
function useTrustedConnection(user: string, server: string): boolean {
  if (envFlag("BOOKING_V2_USE_TRUSTED_CONNECTION")) return true;
  if (envFlag("DB_TRUSTED_CONNECTION") || envFlag("LOCAL_DB_TRUSTED_CONNECTION")) return true;
  // Empty SQL user + non-Azure host → prefer Windows auth for local Express.
  if (!user && server && !/\.database\.windows\.net$/i.test(server)) {
    return dbClassIsLocalLike() || envFlag("BOOKING_V2_WRITE_TEST_OK");
  }
  return false;
}

function normalizeNamedInstanceServer(server: string): string {
  const s = String(server || "").trim();
  if (!s) return s;
  if (s.startsWith(".\\")) return `${os.hostname()}\\${s.slice(2)}`;
  if (s === "." || s.toLowerCase() === "(local)") return os.hostname();
  return s;
}

function buildTrustedConnectionString(server: string, database: string): string {
  const host = normalizeNamedInstanceServer(server);
  return `Driver={ODBC Driver 17 for SQL Server};Server=${host};Database=${database};Trusted_Connection=Yes;TrustServerCertificate=Yes;`;
}

// Current database target (default to cloud for Azure SQL; isolated write env forces local)
let currentDbTarget: DbTarget =
  dbClassIsLocalLike() || envFlag("BOOKING_V2_FORCE_LOCAL_DB") ? "local" : "cloud";

// Local Database Config
const localConfig: sql.config = {
  server: process.env.LOCAL_DB_SERVER || process.env.DB_SERVER || "localhost",
  port: parseInt(process.env.LOCAL_DB_PORT || process.env.DB_PORT || "1433", 10),
  database: process.env.LOCAL_DB_NAME || process.env.DB_DATABASE || process.env.DB_NAME || "HawaiDB",
  user: process.env.LOCAL_DB_USER || process.env.DB_USER || "",
  password: process.env.LOCAL_DB_PASSWORD || process.env.DB_PASSWORD || "",
  options: {
    encrypt: process.env.LOCAL_DB_ENCRYPT === "true" || false,
    trustServerCertificate: process.env.LOCAL_DB_TRUST_CERT === "true" || process.env.DB_TRUST_SERVER_CERTIFICATE === "true" || true,
    enableArithAbort: true,
    charset: "utf8",
  } as any,
  connectionTimeout: 60000,
  requestTimeout: 60000,
  pool: {
    max: 10,
    min: 2,
    idleTimeoutMillis: 30000,
    acquireTimeoutMillis: 60000,
    createTimeoutMillis: 60000,
    destroyTimeoutMillis: 5000,
    reapIntervalMillis: 1000,
    createRetryIntervalMillis: 2000,
  },
};

// Cloud Database Config
const cloudConfig: sql.config = {
  server: process.env.CLOUD_DB_SERVER || process.env.DB_SERVER || "",
  port: parseInt(process.env.CLOUD_DB_PORT || process.env.DB_PORT || "1433", 10),
  database: process.env.CLOUD_DB_NAME || process.env.DB_DATABASE || "HawaiRestaurant",
  user: process.env.CLOUD_DB_USER || process.env.DB_USER || "",
  password: process.env.CLOUD_DB_PASSWORD || process.env.DB_PASSWORD || "",
  options: {
    encrypt: process.env.CLOUD_DB_ENCRYPT !== "false" && process.env.DB_ENCRYPT !== "false",
    trustServerCertificate: process.env.CLOUD_DB_TRUST_CERT === "true" || process.env.DB_TRUST_SERVER_CERTIFICATE === "true",
    enableArithAbort: true,
    charset: "utf8",
  } as any,
  connectionTimeout: 60000,
  requestTimeout: 60000,
  pool: {
    max: 10,
    min: 2,
    idleTimeoutMillis: 30000,
    acquireTimeoutMillis: 60000,
    createTimeoutMillis: 60000,
    destroyTimeoutMillis: 5000,
    reapIntervalMillis: 1000,
    createRetryIntervalMillis: 2000,
  },
};

// Separate pools for local and cloud
let localPoolPromise: Promise<sql.ConnectionPool> | null = null;
let localPool: sql.ConnectionPool | null = null;
let cloudPoolPromise: Promise<sql.ConnectionPool> | null = null;
let cloudPool: sql.ConnectionPool | null = null;

// Legacy single pool (for backward compatibility, points to current target)
let poolPromise: Promise<sql.ConnectionPool> | null = null;
let pool: sql.ConnectionPool | null = null;

async function connectWithRetry(
  config: sql.config,
  target: DbTarget,
  attempt = 1
): Promise<sql.ConnectionPool> {
  try {
    const user = String(config.user || "");
    const server = String(config.server || "");
    const database = String(config.database || "");
    const trusted = useTrustedConnection(user, server);

    console.log(
      `[db:${target}] Connection attempt ${attempt}/${RETRY_MAX_ATTEMPTS}` +
        ` server=${normalizeNamedInstanceServer(server)} db=${database}` +
        ` auth=${trusted ? "trusted/windows" : "sql"}`,
    );

    let newPool: sql.ConnectionPool;
    if (trusted) {
      const nodeRequire = createRequire(path.join(process.cwd(), "package.json"));
      let native: typeof sql;
      try {
        native = nodeRequire("mssql/msnodesqlv8") as typeof sql;
      } catch (loadErr) {
        const msg = loadErr instanceof Error ? loadErr.message : String(loadErr);
        throw new Error(
          `Windows trusted connection requires msnodesqlv8 (optional, Windows/ODBC only). ${msg}`,
        );
      }
      sql = native;
      const connectionString = buildTrustedConnectionString(server, database);
      newPool = await new native.ConnectionPool({
        connectionString,
        connectionTimeout: config.connectionTimeout ?? 60000,
        requestTimeout: config.requestTimeout ?? 60000,
        pool: config.pool,
      } as sql.config).connect();
    } else {
      newPool = await new sql.ConnectionPool(config).connect();
    }

    await assertStagingDbSafetyFence(newPool, target);
    console.log(`[db:${target}] Connected to SQL Server successfully`);
    return newPool;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    console.error(`[db:${target}] Connection attempt ${attempt} failed:`, error.message);

    const code = (error as any).code;
    if (code === 'STAGING_SAFETY' || error.message.includes('[staging-safety]')) {
      throw error;
    }

    if (attempt < RETRY_MAX_ATTEMPTS) {
      console.log(`[db:${target}] Retrying in ${RETRY_DELAY_MS}ms...`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      return connectWithRetry(config, target, attempt + 1);
    }

    throw new Error(`تعذر الاتصال بـ ${target === "local" ? "الخادم المحلي" : "السحابة"} بعد عدة محاولات`);
  }
}

// Get Local Pool
export async function getLocalPool(): Promise<sql.ConnectionPool> {
  if (localPool && localPool.connected) {
    return localPool;
  }

  if (localPoolPromise) {
    return localPoolPromise;
  }

  localPoolPromise = connectWithRetry(localConfig, "local")
    .then((newPool) => {
      localPool = newPool;
      localPool.on("error", (err) => {
        console.error("[db:local] Pool error:", err.message);
        localPool = null;
        localPoolPromise = null;
      });
      return localPool;
    })
    .catch((err) => {
      localPoolPromise = null;
      throw err;
    });

  return localPoolPromise;
}

// Get Cloud Pool
export async function getCloudPool(): Promise<sql.ConnectionPool> {
  if (cloudPool && cloudPool.connected) {
    return cloudPool;
  }

  if (cloudPoolPromise) {
    return cloudPoolPromise;
  }

  cloudPoolPromise = connectWithRetry(cloudConfig, "cloud")
    .then((newPool) => {
      cloudPool = newPool;
      cloudPool.on("error", (err) => {
        console.error("[db:cloud] Pool error:", err.message);
        cloudPool = null;
        cloudPoolPromise = null;
      });
      // One-shot registry sync on first successful cloud connect (not per getPool).
      void import("./pages-sync")
        .then((m) => m.syncPagesRegistry(newPool))
        .then(() => import("./roles-sync").then((m) => m.syncRolesRegistry(newPool)))
        .catch(() => {});
      return cloudPool;
    })
    .catch((err) => {
      cloudPoolPromise = null;
      throw err;
    });

  return cloudPoolPromise;
}

// Get current target pool (legacy compatibility)
export async function getPool(): Promise<sql.ConnectionPool> {
  const p = currentDbTarget === "local" ? await getLocalPool() : await getCloudPool();
  try {
    const { primeCashMoveReversalColumnsCache } = await import(
      "@/lib/treasury/liveCashMoveSql"
    );
    await primeCashMoveReversalColumnsCache(p);
  } catch {
    /* non-fatal: keep sync predicates on safe 1=1 default */
  }
  return p;
}

/**
 * Intentional registry bootstrap (pages + roles).
 * Must NOT run from the generic getPool() booking/API hot path.
 */
export async function ensureDbRegistrySync(
  pool?: sql.ConnectionPool,
): Promise<void> {
  const db = pool ?? (await getPool());
  try {
    const pages = await import("./pages-sync");
    await pages.syncPagesRegistry(db);
    const roles = await import("./roles-sync");
    await roles.syncRolesRegistry(db);
  } catch {
    /* non-fatal */
  }
}

// Get pool by specific target
export async function getPoolByTarget(target: DbTarget): Promise<sql.ConnectionPool> {
  return target === "local" ? getLocalPool() : getCloudPool();
}

// Get current database target
export function getCurrentDbTarget(): DbTarget {
  return currentDbTarget;
}

// Set database target
export async function setDbTarget(target: DbTarget): Promise<void> {
  console.log(`[db] Switching from ${currentDbTarget} to ${target}`);
  
  // Close current pool if connected
  if (target !== currentDbTarget) {
    await closePool();
  }
  
  currentDbTarget = target;
  console.log(`[db] Now using ${target} database`);
}

// Toggle between local and cloud
export async function toggleDbTarget(): Promise<DbTarget> {
  const newTarget = currentDbTarget === "local" ? "cloud" : "local";
  await setDbTarget(newTarget);
  return newTarget;
}

// Get connection info
export function getDbConnectionInfo() {
  return {
    target: currentDbTarget,
    local: {
      server: localConfig.server,
      database: localConfig.database,
    },
    cloud: {
      server: cloudConfig.server,
      database: cloudConfig.database,
    },
  };
}

export function getUserFriendlyError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : "";

  if (
    name === "SessionConfigError" ||
    message.includes("SESSION_SECRET must be configured")
  ) {
    return "إعداد الجلسة غير مكتمل على الخادم — يلزم ضبط SESSION_SECRET";
  }

  if (message.includes("ETIMEOUT") || message.includes("timeout")) {
    return "تعذر الاتصال بالخادم، يرجى التحقق من الإنترنت والمحاولة مرة أخرى";
  }
  if (message.includes("ECONNREFUSED") || message.includes("connect")) {
    return "تعذر الاتصال بالخادم، حاول مرة أخرى";
  }
  if (
    message.includes("Login failed") ||
    message.includes("password") ||
    message.includes("authentication")
  ) {
    return "خطأ في الاتصال بالخادم";
  }

  return "تعذر الاتصال بالخادم، حاول مرة أخرى";
}

export async function closePool(): Promise<void> {
  if (localPool) {
    await localPool.close();
    localPool = null;
    localPoolPromise = null;
  }
  if (cloudPool) {
    await cloudPool.close();
    cloudPool = null;
    cloudPoolPromise = null;
  }
  pool = null;
  poolPromise = null;
  console.log("[db] All pools closed");
}

export async function closeLocalPool(): Promise<void> {
  if (localPool) {
    await localPool.close();
    localPool = null;
    localPoolPromise = null;
    console.log("[db:local] Pool closed");
  }
}

export async function closeCloudPool(): Promise<void> {
  if (cloudPool) {
    await cloudPool.close();
    cloudPool = null;
    cloudPoolPromise = null;
    console.log("[db:cloud] Pool closed");
  }
}

const ALLOWED_INV_TABLES = ['TblCashMove', 'TblinvServHead'] as const;
type AllowedInvTable = (typeof ALLOWED_INV_TABLES)[number];

/**
 * Safely allocates the next invID for a given table and invType using SQL Server
 * application locks (sp_getapplock). Must be called inside an active transaction.
 * The application lock is released automatically on commit or rollback.
 *
 * @param transaction   Active sql.Transaction
 * @param tableName     Invoice table (TblCashMove or TblinvServHead)
 * @param invType       Invoice type (e.g. 'مصروفات', 'ايرادات', 'مبيعات')
 * @param lockTimeoutMs How long to wait for the application lock (default 5000ms)
 * @returns Next sequential invID
 * @throws Error with code 'TREASURY_BUSY' and statusCode 503 if lock cannot be acquired
 */
export async function allocateInvID(
  transaction: sql.Transaction,
  tableName: AllowedInvTable,
  invType: string,
  lockTimeoutMs: number = 5000
): Promise<number> {
  if (!ALLOWED_INV_TABLES.includes(tableName)) {
    throw new Error(`Invalid invoice table: ${tableName}`);
  }

  const lockResource = `SqlAllocator:${tableName}:invID:${invType}`;

  const lockReq = new sql.Request(transaction)
    .input('lockResource', sql.NVarChar(255), lockResource)
    .input('lockTimeout', sql.Int, lockTimeoutMs);

  const lockResult = await lockReq.query(`
    DECLARE @LockResult INT;
    EXEC @LockResult = sp_getapplock
      @Resource = @lockResource,
      @LockMode = 'Exclusive',
      @LockOwner = 'Transaction',
      @LockTimeout = @lockTimeout;
    SELECT @LockResult AS lockResult;
  `);

  const result = lockResult.recordset[0].lockResult as number;
  if (result < 0) {
    // Preserve the exact SQL lock return code; the caller may retry only
    // -1/-3 after its entire transaction has been successfully rolled back.
    throw new InvoiceAllocatorBusyError(result);
  }

  const idReq = new sql.Request(transaction)
    .input('invType', sql.NVarChar(20), invType);
  // Treasury sale deletion removes the header but retains the original cash
  // movement (marked reversed) and its outbox history. Reusing that invoice id
  // collides with the historical sale idempotency key. Include ALL sale cash
  // movements, including reversed ones, under the same transaction-owned lock.
  // Preserve the allocator's existing non-locking reads: delete/update paths
  // acquire cash/header locks in a different order from create.
  // Other invoice namespaces keep their existing allocation behavior.
  const idResult = await idReq.query(tableName === 'TblinvServHead' && invType === 'مبيعات' ? `
    SELECT ISNULL(MAX(invID), 0) + 1 AS newInvID
    FROM (
      SELECT MAX(invID) AS invID
      FROM dbo.TblinvServHead WITH (NOLOCK)
      WHERE invType = @invType
      UNION ALL
      SELECT MAX(invID) AS invID
      FROM dbo.TblCashMove WITH (NOLOCK)
      WHERE invType = @invType
    ) AS SaleInvoiceHistory;
  ` : `
    SELECT ISNULL(MAX(invID), 0) + 1 AS newInvID
    FROM [dbo].[${tableName}] WITH (NOLOCK)
    WHERE invType = @invType;
  `);

  const next = Number(idResult.recordset[0].newInvID);
  if (tableName !== 'TblinvServHead' || invType !== 'مبيعات') return next;

  // DRVO-024 keeps committed request records even after invoice removal.
  // Check them independently of feature flags: emergency rollback or legacy
  // hard-delete must not make an old invoice ID available to a different sale.
  // Dynamic SQL is necessary on a database predating the additive migration.
  // The filtered index from DRVO-031 avoids scanning pending request ranges.
  const history = await new sql.Request(transaction).query(`
    IF OBJECT_ID(N'dbo.TblPosSaleRequest',N'U') IS NULL
      SELECT 0 AS historicalMax;
    ELSE
      EXEC sys.sp_executesql N'SELECT ISNULL(MAX(InvID),0) AS historicalMax
        FROM dbo.TblPosSaleRequest WITH (READCOMMITTEDLOCK)
        WHERE InvID IS NOT NULL;';
  `);
  const max = Number(history.recordset[0]?.historicalMax);
  const allocated = Math.max(next,max+1);
  if (!Number.isSafeInteger(next)||next<1||!Number.isSafeInteger(max)||max<0||
      !Number.isSafeInteger(allocated)||allocated>2147483647) throw Error('SALE_INVOICE_ID_RANGE_EXHAUSTED');
  return allocated;
}
