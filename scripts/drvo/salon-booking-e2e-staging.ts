#!/usr/bin/env npx tsx
/**
 * Salon Pack real-SQL acceptance: isolated disposable tenant → service → barber
 * → weekly rota → public slot → signed plan → booking → replay → cleanup.
 * Run ONLY on last132_agent as drvo_agent, through dedicated staging tunnel.
 * No .env.local, no external messages, no CUT writes, no production access.
 */
import Module from 'module';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import sql from 'mssql';

const loader = Module as unknown as { _load: (name: string, parent: unknown, isMain: boolean) => unknown };
const originalLoad = loader._load;
loader._load = function guardedServerOnly(name, parent, isMain) {
  if (name === 'server-only') return {};
  return originalLoad.call(loader, name, parent, isMain);
};

const EXPECTED_DB = 'last132_agent';
const EXPECTED_LOGIN = 'drvo_agent';
const SMOKE_PHONE = '010' + String(crypto.randomInt(10000000, 99999999));
const REQUEST_KEY = 'SALON-E2E-' + crypto.randomBytes(8).toString('hex');
const attributionMode = process.env.BOOKING_ATTRIBUTION_STAGING_ACCEPTANCE === '1';
const WRONG_TENANT_KEY = REQUEST_KEY + '-WRONG-TENANT';

function check(value: unknown, description: string): asserts value {
  if (!value) throw new Error(description);
  console.log('PASS: ' + description);
}

function forceStagingConfig() {
  const password = process.env.DRVO_STAGING_DB_PASSWORD;
  if (!password) throw new Error('Missing DRVO_STAGING_DB_PASSWORD; refusing to run');
  if (process.env.DB_DATABASE === 'last132' || process.env.CLOUD_DB_NAME === 'last132') {
    throw new Error('Production database environment detected; refusing to run');
  }
  const host = process.env.DRVO_STAGING_DB_SERVER || '127.0.0.1';
  const port = process.env.DRVO_STAGING_DB_PORT || '14330';
  Object.assign(process.env, {
    DB_SERVER: host, DB_PORT: port, DB_DATABASE: EXPECTED_DB, DB_USER: EXPECTED_LOGIN,
    DB_PASSWORD: password, DB_ENCRYPT: 'false', DB_TRUST_SERVER_CERTIFICATE: 'true',
    CLOUD_DB_SERVER: host, CLOUD_DB_PORT: port, CLOUD_DB_NAME: EXPECTED_DB,
    CLOUD_DB_USER: EXPECTED_LOGIN, CLOUD_DB_PASSWORD: password,
    CLOUD_DB_ENCRYPT: 'false', CLOUD_DB_TRUST_CERT: 'true',
    SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
  });
  return {
    server: host, port: Number(port), database: EXPECTED_DB,
    user: EXPECTED_LOGIN, password,
    options: { encrypt: false, trustServerCertificate: true, enableArithAbort: true },
    requestTimeout: 120000,
  } satisfies sql.config;
}

async function assertStaging(pool: sql.ConnectionPool) {
  const result = await pool.request().query("SELECT DB_NAME() AS databaseName, SUSER_SNAME() AS loginName");
  const identity = result.recordset[0];
  check(identity?.databaseName === EXPECTED_DB, 'Connected to last132_agent only');
  check(String(identity?.loginName).toLowerCase() === EXPECTED_LOGIN, 'Using drvo_agent only');
}

function futureDate(days: number): string {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  const date = new Date(today + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Libraries used by the booking stack may keep pooled SQL requests/handles alive
 * after the complete staging proof. Closing is best-effort only AFTER tenant
 * cleanup has been verified; do not hang the job just to drain test connections.
 */
async function closeSmokePool(pool: sql.ConnectionPool, maxWaitMs = 12_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      pool.close(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('SQL pool close deadline exceeded')), maxWaitMs);
      }),
    ]);
    console.log('PASS: Smoke SQL pool closed');
  } catch (err) {
    console.warn(
      'WARN: Test SQL pool did not close cleanly after cleanup:',
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function main() {
  if (attributionMode && (process.env.CI !== 'true' ||
      process.env.DRVO_STAGING_DB_SERVER !== '127.0.0.1' ||
      process.env.DRVO_STAGING_DB_PORT !== '14330')) {
    throw new Error('Attribution acceptance requires the dedicated CI staging tunnel');
  }
  const config = forceStagingConfig();
  const pool = await sql.connect(config);
  let tenantCode: string | null = null;
  let booked = false;
  try {
    await assertStaging(pool);
    if (attributionMode) {
      // Read-only preflight; never apply all pending migrations from a booking smoke.
      const { bookingMarketingAttributionMigration: migration } = await import('./migrations/039-booking-marketing-attribution');
      const inventory = await pool.request().query(`
        SELECT MigrationId, MigrationKey, Checksum
        FROM dbo.DrvoSchemaMigration ORDER BY MigrationId
      `);
      // Registry metadata only. No business records, credentials, or arbitrary DB text.
      const safe = inventory.recordset.map(row => ({
        id: Number(row.MigrationId),
        key: String(row.MigrationKey),
        checksum: String(row.Checksum).toLowerCase(),
      }));
      check(safe.every(row => Number.isSafeInteger(row.id) && row.id > 0 &&
        /^[a-z0-9-]{1,64}$/.test(row.key) && /^[a-f0-9]{64}$/.test(row.checksum)),
        'Migration inventory metadata has expected shape');
      console.log('STAGING_MIGRATION_INVENTORY ' + JSON.stringify(safe));
      const { DRVO_MIGRATIONS, assertDrvoMigrationManifestValid } = await import('./migrations');
      const { inspectBookingAttributionRegistry } = await import('./booking-attribution-registry');
      assertDrvoMigrationManifestValid();
      const admission = inspectBookingAttributionRegistry(DRVO_MIGRATIONS, safe, migration);
      console.log('ATTRIBUTION_MIGRATION_EXPECTED ' + JSON.stringify({
        id: migration.migrationId, key: migration.migrationKey, checksum: migration.checksum,
      }));
      console.log('ATTRIBUTION_STAGING_ADMISSION ' + JSON.stringify(admission));
      const { planBookingAttributionStaging } = await import('./booking-attribution-registry');
      const schemaVerified = await migration.verify({pool,database:EXPECTED_DB,appCommitSha:process.env.DEPLOY_COMMIT_SHA ?? null});
      const column = await pool.request().query(`
        SELECT CASE WHEN OBJECT_ID(N'dbo.Bookings', N'U') IS NOT NULL THEN 1 ELSE 0 END AS tableExists,
          CASE WHEN EXISTS (SELECT 1 FROM sys.columns
            WHERE object_id = OBJECT_ID(N'dbo.Bookings', N'U')
              AND name = N'MarketingAttributionJson') THEN 1 ELSE 0 END AS columnExists
      `);
      const state = Number(column.recordset[0]?.tableExists) !== 1 ? 'incompatible'
        : schemaVerified.ok ? 'compatible'
        : Number(column.recordset[0]?.columnExists) === 0 ? 'absent' : 'incompatible';
      const reviewPlan = planBookingAttributionStaging(DRVO_MIGRATIONS, safe, migration, state);
      console.log('ATTRIBUTION_STAGING_REVIEW_PLAN ' + JSON.stringify(reviewPlan));
      // Successful diagnostic execution is never proof of E2E readiness.
      if (process.env.BOOKING_ATTRIBUTION_STAGING_PLAN_ONLY === '1') {
        check(reviewPlan.readyForApproval || reviewPlan.alreadyApplied, 'Only expected 039 pending or verified applied state is admissible');
        // Recovery admission diagnostic only: current staging database and server
        // permission metadata, no msdb history, backup, restore, or privilege changes.
        const recovery = (await pool.request().query(`
          SELECT HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'BACKUP DATABASE') AS canBackup,
            HAS_PERMS_BY_NAME(NULL, NULL, 'CREATE ANY DATABASE') AS canCreateDatabase,
            IS_SRVROLEMEMBER('sysadmin') AS sysadminRole,
            IS_SRVROLEMEMBER('dbcreator') AS dbcreatorRole,
            IS_MEMBER('db_owner') AS dbOwnerRole,
            (SELECT COALESCE(SUM(CONVERT(bigint,size)),0) FROM sys.database_files) AS allocatedPages
        `)).recordset[0];
        const flag = (value: unknown) => value === 1 || value === true ? true
          : value === 0 || value === false ? false : null;
        const pages = Number(recovery?.allocatedPages);
        console.log('ATTRIBUTION_STAGING_RECOVERY_PREFLIGHT ' + JSON.stringify({
          database: EXPECTED_DB, login: EXPECTED_LOGIN,
          canBackupDatabase: flag(recovery?.canBackup),
          canCreateDatabase: flag(recovery?.canCreateDatabase),
          sysadminRole: flag(recovery?.sysadminRole),
          dbcreatorRole: flag(recovery?.dbcreatorRole),
          dbOwnerRole: flag(recovery?.dbOwnerRole),
          allocatedMiB: Number.isSafeInteger(pages) && pages >= 0 ? Math.ceil(pages / 128) : null,
          recoveryVerified: false,
          note: 'Permission probe only; actual backup and isolated restore proof remain mandatory.',
        }));
        console.log('ATTRIBUTION_STAGING_PLAN_ONLY_PASS; no schema or business writes');
        return;
      }
      check(admission.ready, 'Canonical migration registry and exact candidate verified; blockers=' + admission.blockers.join(','));
      const verified = await migration.verify({pool,database:EXPECTED_DB,appCommitSha:process.env.DEPLOY_COMMIT_SHA ?? null});
      check(verified.ok, 'Compatible attribution column verified on staging');
      process.env.BOOKING_MARKETING_ATTRIBUTION_ENABLED = 'true';
      process.env.BOOKING_PHASE_6C_VERIFIER = 'enabled';
    }
    // Dynamic imports happen after staging-only environment and DB identity checks.
    const { parsePublicSignupInput, buildOnboardingRequest } = await import('../../src/platform/publicSignup/service');
    const { findIndustryPack } = await import('../../src/packs');
    const { onboardBusiness, defaultOnboardingDeps } = await import('../../src/platform/onboarding/wizard/coordinator');
    const { saveEmployeeBranchWeeklySchedule } = await import('../../src/lib/hr/employeeBranchScheduleSave');
    const { getPublicBookingServicesCatalog } = await import('../../src/lib/booking/publicBookingServices');
    const { getPublicAvailableSlots } = await import('../../src/lib/booking/publicBookingAvailability');
    const { evaluatePublicBookingSelection } = await import('../../src/lib/booking/publicBookingSelectionEvaluator');
    const { createPublicBooking } = await import('../../src/lib/booking/publicBookingCreate');
    const { reschedulePublicBooking } = await import('../../src/lib/booking/publicBookingReschedule');
    const { cancelPublicBooking } = await import('../../src/lib/booking/publicBookingCancellation');
    const { resolvePublicBookingBranchContext, invalidatePublicBookingBranchContextCache } = await import('../../src/lib/booking/publicBookingBranchContext');
    const { invalidatePublicBookingTenancyCache } = await import('../../src/lib/booking/publicBookingTenancy');
    const { invalidatePublicSettingsCache } = await import('../../src/lib/publicBookingHelpers');
    const { resetTenantAccessGate } = await import('../../src/platform/commercial/tenantAccessGate');

    const input = parsePublicSignupInput({
      industry: 'salon', needs: ['booking'], contactName: 'Salon QA Owner',
      businessName: 'DRVO Salon Booking Acceptance', phone: SMOKE_PHONE,
      password: 'StagingOnlyPass123!', startMode: 'demo',
    });
    const req = buildOnboardingRequest(input);
    if (attributionMode) {
      check(/^DRVO_[0-9A-F]{10}$/i.test(req.business.tenantCode), 'Generated synthetic tenant identity');
      const existing = await pool.request()
        .input('code',sql.NVarChar(64),req.business.tenantCode)
        .query('SELECT COUNT(*) AS n FROM dbo.Tenant WHERE Code=@code');
      check(Number(existing.recordset[0].n) === 0, 'No preexisting tenant can be selected for cleanup');
    }
    tenantCode = req.business.tenantCode;
    check(req.branches[0].branchName !== 'الفرع الرئيسي', 'Branch name is signup-specific');
    check(req.services.length > 0 && req.employees.length > 0, 'Salon demo includes services and barbers');
    req.subscription = { planCode: 'starter', status: 'active' };
    const actors = await pool.request().query("SELECT TOP 1 UserID FROM dbo.TblUser WHERE ISNULL(isDeleted,0)=0 ORDER BY UserID");
    check(actors.recordset.length === 1, 'Onboarding actor exists in staging');
    const actor = { actorUserId: Number(actors.recordset[0].UserID), actorUserName: 'salon-e2e-staging' };
    const onboarding = await onboardBusiness(req, actor, defaultOnboardingDeps(findIndustryPack));
    check(onboarding.complete, 'Tenant onboarding stages completed');
    const tenantId = onboarding.core.tenantId;
    const branchCode = onboarding.core.branchCode;
    // Resolve the new branch through its tenant-owned Location.
    const owned = await pool.request().input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('branchCode', sql.NVarChar(30), branchCode).query(`SELECT LegacyBranchId AS branchId FROM dbo.Location WHERE TenantId=@tenantId AND BranchCode=@branchCode`);
    check(owned.recordset.length === 1, 'New branch is owned by the fresh tenant');
    const branchId = Number(owned.recordset[0].branchId);
    const staff = await pool.request().input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('name', sql.NVarChar(200), req.employees[0].name)
      .query("SELECT EmpID FROM dbo.TblEmp WHERE TenantId=@tenantId AND EmpName=@name");
    check(staff.recordset.length === 1, 'New barber belongs to the tenant');
    const empId = Number(staff.recordset[0].EmpID);
    check(req.employees.length >= 2, 'Staging salon pack provides a separate alternative barber');
    const altStaff = await pool.request()
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('name', sql.NVarChar(200), req.employees[1].name)
      .query("SELECT EmpID FROM dbo.TblEmp WHERE TenantId=@tenantId AND EmpName=@name");
    check(altStaff.recordset.length === 1, 'Second staging barber exists in isolated tenant');
    const altEmpId = Number(altStaff.recordset[0].EmpID);

    // One controlled staging test roster. Payroll validation is outside booking scope.
    await saveEmployeeBranchWeeklySchedule({
      empId, branchId, effectiveFrom: futureDate(0), skipPayrollCheck: true,
      cells: Array.from({ length: 7 }, (_, dayOfWeek) => ({
        dayOfWeek, isWorking: true, startTime: '11:00', endTime: '23:00', canReceiveBookings: true,
      })),
    });
    await saveEmployeeBranchWeeklySchedule({
      empId: altEmpId, branchId, effectiveFrom: futureDate(0), skipPayrollCheck: true,
      cells: Array.from({ length: 7 }, (_, dayOfWeek) => ({
        dayOfWeek, isWorking: true, startTime: '11:00', endTime: '23:00', canReceiveBookings: true,
      })),
    });
    await pool.request().input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('branchId', sql.Int, branchId).input('branchCode', sql.NVarChar(30), branchCode)
      .query(`UPDATE b SET LifecycleStatus=N'PUBLIC_LIVE', PublicBookingEnabled=1, ExternalNotificationsEnabled=0
        FROM dbo.TblBranch b INNER JOIN dbo.Location l ON l.LegacyBranchId=b.BranchID
        WHERE b.BranchID=@branchId AND b.BranchCode=@branchCode AND l.TenantId=@tenantId;
        UPDATE dbo.QueueBookingSettings SET BookingEnabled=1 WHERE BranchID=@branchId;`);
    resetTenantAccessGate();
    invalidatePublicBookingTenancyCache();
    invalidatePublicBookingBranchContextCache(branchCode);
    invalidatePublicSettingsCache(branchId);

    const branch = await resolvePublicBookingBranchContext({
      branchCode, purpose: 'public_booking', expectedTenantId: tenantId,
    });
    const catalog = await getPublicBookingServicesCatalog(branch);
    const service = catalog.services.find((row) => row.nameEn === 'Hair Cut') ?? catalog.services[0];
    check(service && service.price > 0, 'Fresh salon has bookable service');
    let date: string | null = null;
    let slot: { time: string; dayOffset: 0 | 1; barbers: Array<{ empId: number }> } | null = null;
    for (let offset = 1; offset <= 10; offset++) {
      const candidate = futureDate(offset);
      const slots = await getPublicAvailableSlots({
        branchCode, date: candidate, serviceIds: [service.serviceId], empId, expectedTenantId: tenantId,
      });
      const found = slots.slots.find((s) => s.barbers.some((b) => b.empId === empId));
      if (found) { date = candidate; slot = found; break; }
    }
    check(date && slot, 'Staging barber has public future slot');
    const plan = await evaluatePublicBookingSelection({
      branchCode, date, time: slot.time, dayOffset: slot.dayOffset,
      serviceIds: [service.serviceId], empId, mode: 'specific_barber',
      purpose: 'plan', expectedTenantId: tenantId,
    });
    check(plan.available && plan.planToken, 'Signed booking plan is available');
    const payload = {
      branchCode, date, time: slot.time, dayOffset: slot.dayOffset,
      serviceIds: [service.serviceId], empId, mode: 'specific_barber',
      customer: { name: 'Salon Acceptance Client', phone: SMOKE_PHONE },
      clientRequestId: REQUEST_KEY, planToken: plan.planToken,
      suppressNotification: true, expectedTenantId: tenantId,
    } as const;
    if (attributionMode) {
      const { setBookingCreateTestHooks, clearBookingCreateTestHooks, PublicBookingCreateError } =
        await import('../../src/lib/booking/publicBookingCreate');
      const touch = {source:'google',medium:'organic',campaign:'gbp_gleem',content:'booking_button',
        landingPath:'/branches/gleem',capturedAt:Date.now()};
      const attribution = {version:1,firstTouch:touch,lastTouch:touch};
      const request = {...payload,marketingAttribution:attribution};
      const count = async () => Number((await pool.request().input('branchId',sql.Int,branchId)
        .query('SELECT COUNT(*) AS n FROM dbo.Bookings WHERE BranchID=@branchId')).recordset[0].n);
      const before = await count();
      // The wrong tenant uses a different idempotency key; it cannot replay the valid request.
      let denied = false;
      try {
        await createPublicBooking({...request,expectedTenantId:crypto.randomUUID(),clientRequestId:WRONG_TENANT_KEY});
      } catch (err) { denied = err instanceof Error; }
      check(denied && await count() === before, 'Wrong tenant cannot create a booking in synthetic branch');
      let reachedInsert = false;
      let rolledBack = false;
      setBookingCreateTestHooks({postBookingHeadInsert:()=>{reachedInsert=true; throw new Error('synthetic attribution rollback');}});
      try { await createPublicBooking(request); }
      catch (err) { rolledBack = err instanceof PublicBookingCreateError; }
      finally { clearBookingCreateTestHooks(); }
      check(reachedInsert && rolledBack && await count() === before, 'Failure after head INSERT rolls back booking and attribution');
      const created = await createPublicBooking(request);
      const bookingId = Number(created.body.booking.id);
      booked = created.httpStatus === 201 && bookingId > 0;
      check(booked && await count() === before+1, 'Retry commits exactly one synthetic booking');
      const read = async () => (await pool.request()
        .input('bookingId',sql.Int,bookingId).input('branchId',sql.Int,branchId)
        .query('SELECT Source,MarketingAttributionJson FROM dbo.Bookings WHERE BookingID=@bookingId AND BranchID=@branchId')).recordset[0];
      const original = await read();
      check(original?.Source === 'online' && isDeepStrictEqual(JSON.parse(original.MarketingAttributionJson), attribution),
        'Actual central create stored normalized attribution on the expected branch');
      const changed = {...touch, campaign:'gbp_camp_caesar'};
      const replay = await createPublicBooking({...request,marketingAttribution:{version:1,firstTouch:changed,lastTouch:changed}});
      check(replay.body.meta.idempotentReplay === true && Number(replay.body.booking.id) === bookingId,
        'Changed attribution on same booking request replays original booking');
      check((await read()).MarketingAttributionJson === original.MarketingAttributionJson &&
        await count() === before+1, 'Replay never overwrites first committed marketing attribution');
      check(created.body.whatsapp?.scheduled === false, 'No customer WhatsApp scheduled');
      console.log('BOOKING_ATTRIBUTION_STAGING_ACCEPTANCE_PASS');
      return; // shared finally cleans only synthetic tenant and generated request keys
    }
    const created = await createPublicBooking(payload);
    check(created.httpStatus === 201 && created.body.booking.id, 'Booking successfully persisted');
    booked = true;
    check(created.body.whatsapp?.scheduled === false, 'No customer WhatsApp scheduled');
    const bookingId = Number(created.body.booking.id);
    const persisted = await pool.request().input('bookingId', sql.Int, bookingId).query(`SELECT BookingID, BranchID, AssignedEmpID FROM dbo.Bookings WHERE BookingID=@bookingId`);
    check(persisted.recordset[0]?.BranchID === branchId, 'Persisted booking uses new salon branch');
    check(persisted.recordset[0]?.AssignedEmpID === empId, 'Persisted booking uses new salon barber');
    // CUT STAFF staff lifecycle: real disposable-tenant SQL transitions.
    const { advanceStaffBookingPhase, getStaffBookingPhase } =
      await import('../../src/lib/employee-portal/bookingLifecycle');
    const lifecycleActor = { bookingId, empId, tenantId };
    try {
      const badStart = await advanceStaffBookingPhase({ ...lifecycleActor, action: 'start' });
      check(!badStart.ok && badStart.status === 409, 'Service cannot begin before arrival');
      const arrived = await advanceStaffBookingPhase({ ...lifecycleActor, action: 'arrive' });
      check(arrived.ok && arrived.phase === 'arrived', 'Assigned barber confirms arrival');
      const duplicateArrive = await advanceStaffBookingPhase({ ...lifecycleActor, action: 'arrive' });
      check(duplicateArrive.ok && duplicateArrive.alreadyApplied,
        'Arrival confirmation replay is idempotent');
      const started = await advanceStaffBookingPhase({ ...lifecycleActor, action: 'start' });
      check(started.ok && started.phase === 'in_service', 'Assigned barber starts service');
      const finished = await advanceStaffBookingPhase({ ...lifecycleActor, action: 'finish' });
      check(finished.ok && finished.phase === 'finished',
        'Assigned barber finishes service without creating a paid invoice');
      const phase = await getStaffBookingPhase(lifecycleActor);
      check(phase === 'finished', 'Finished phase is durably visible to cashier handoff gate');
      const wrongEmployee = await advanceStaffBookingPhase({
        ...lifecycleActor, empId: empId + 99999, action: 'arrive',
      });
      check(!wrongEmployee.ok && wrongEmployee.status === 404,
        'Another employee cannot mutate a booking they do not own');
      const notPaid = await pool.request().input('bookingId', sql.Int, bookingId)
        .query('SELECT Status,ConvertedInvID FROM dbo.Bookings WHERE BookingID=@bookingId');
      check(notPaid.recordset[0].ConvertedInvID == null &&
        String(notPaid.recordset[0].Status).toLowerCase() !== 'completed',
        'Finishing service never marks an invoice paid');
      console.log('SALON_STAFF_LIFECYCLE_E2E_STAGING_PASS');
    } finally {
      await pool.request().input('bookingId', sql.Int, bookingId)
        .query(
          "IF OBJECT_ID(N'dbo.TblBookingStaffLifecycle',N'U') IS NOT NULL " +
          "DELETE FROM dbo.TblBookingStaffLifecycle WHERE BookingID=@bookingId"
        );
    }

    const replay = await createPublicBooking(payload);
    check(replay.body.meta.idempotentReplay === true, 'Retry reuses the existing booking');

    // Moving a booking is a single atomic update, not cancel-and-create.
    // Use a second advertised slot for the SAME new tenant and barber.
    const nextSlots = await getPublicAvailableSlots({
      branchCode, date, serviceIds: [service.serviceId], empId, expectedTenantId: tenantId,
    });
    const nextSlot = nextSlots.slots.find((s) => s.time !== slot.time && s.barbers.some((b) => b.empId === empId));
    check(nextSlot, 'Alternative staging appointment is available');
    const moveInput = {
      code: String(created.body.booking.code),
      phone: SMOKE_PHONE,
      desired: {
        workDate: date,
        time: nextSlot.time,
        empId,
        branchCode,
        serviceIds: [service.serviceId],
      },
      idempotencyKey: REQUEST_KEY + '-MOVE',
      suppressCustomerWhatsApp: true,
    };
    const moved = await reschedulePublicBooking(moveInput);
    check(moved.ok && moved.bookingId === bookingId, 'Existing salon booking moved successfully');
    const movedPersisted = await pool.request().input('bookingId', sql.Int, bookingId)
      .query('SELECT BookingID, BranchID, AssignedEmpID, StartTime FROM dbo.Bookings WHERE BookingID=@bookingId');
    check(movedPersisted.recordset[0]?.BranchID === branchId, 'Move preserves salon branch ownership');
    check(movedPersisted.recordset[0]?.AssignedEmpID === empId, 'Move preserves salon barber');
    const movedReplay = await reschedulePublicBooking(moveInput);
    check(movedReplay.idempotentReplay === true && movedReplay.bookingId === bookingId, 'Move replay does not create another booking');

    // CUT STAFF addon: real SQL in the disposable salon tenant only. Preview
    // does not reserve; only one concurrent submit may commit the new duration.
    const { previewAddon, reserveAddon } = await import('../../src/lib/employee-portal/bookingAddonAvailability');
    const addonActor = { bookingId, empId, tenantId, proId: service.serviceId };
    const addonPreview = await previewAddon(addonActor);
    check(addonPreview.available === true, 'Employee addon preview finds a free extension');
    const beforeAddonRows = await pool.request().input('bid', sql.Int, bookingId)
      .query('SELECT COUNT(*) AS count FROM dbo.BookingServices WHERE BookingID=@bid');
    const beforeCount = Number(beforeAddonRows.recordset[0]?.count || 0);
    const [addonA, addonB] = await Promise.all([
      reserveAddon({ ...addonActor, expectedEndAt: addonPreview.expectedEndAt }),
      reserveAddon({ ...addonActor, expectedEndAt: addonPreview.expectedEndAt }),
    ]);
    check([addonA, addonB].filter(r => r.ok).length === 1,
      'Exactly one concurrent addon request reserves extra time');
    check([addonA, addonB].filter(r => !r.ok).length === 1,
      'Stale duplicate addon request is rejected');
    const afterAddon = await pool.request().input('bid', sql.Int, bookingId).query(`
      SELECT b.AbsoluteEndUtc, b.EndTime,
        (SELECT COUNT(*) FROM dbo.BookingServices bs WHERE bs.BookingID=b.BookingID) AS LineCount
      FROM dbo.Bookings b WHERE b.BookingID=@bid
    `);
    check(Number(afterAddon.recordset[0]?.LineCount) === beforeCount + 1,
      'Confirmed addon persists exactly one new booking service row');
    check(new Date(afterAddon.recordset[0]?.AbsoluteEndUtc).getTime() > new Date(addonPreview.expectedEndAt).getTime(),
      'Confirmed addon extends the persisted booking end time');
    const repeatAfterSuccess = await reserveAddon({ ...addonActor, expectedEndAt: addonPreview.expectedEndAt });
    check(!repeatAfterSuccess.ok && repeatAfterSuccess.status === 409,
      'Old preview token cannot be replayed after successful extension');
    // Reject handoffs containing services without reserved time.
    const { upsertEmployeeHandoff, claimHandoffForPos } = await import('../../src/lib/booking/cashierHandoff');
    const extraHandoff = await upsertEmployeeHandoff({
      bookingId, empId, tenantId,
      services: [{ proId: service.serviceId, qty: beforeCount + 2, source: 'added' }],
    });
    check(!extraHandoff.ok && extraHandoff.error === 'services_not_reserved',
      'POS refuses addon quantities that were not booked');
    const handoff = await upsertEmployeeHandoff({
      bookingId, empId, tenantId,
      services: [{ proId: service.serviceId, qty: beforeCount + 1, source: 'booked' }],
    });
    check(handoff.ok, 'POS accepts booked service quantities');
    if (handoff.ok) {
      const cart = await claimHandoffForPos({
        handoffId: handoff.handoffId, branchId, tenantId, userId: actor.actorUserId,
      });
      check(cart.ok && cart.lines.filter(line =>
        line.ProID === service.serviceId && line.EmpID === empId)
        .reduce((qty, line) => qty + line.Qty, 0) === beforeCount + 1,
        'POS cart receives added service with performing employee');
      // The staging handoff is a disposable test record; allow cancellation below.
      await pool.request().input('id', sql.Int, handoff.handoffId)
        .query('DELETE FROM dbo.TblBookingCashierHandoff WHERE HandoffID=@id');
    }

    // One disposable follow-up booking begins 10m into the would-be extension.
    // Its priority must block the addon. All writes belong to the staging tenant.
    const newEnd = new Date(afterAddon.recordset[0].AbsoluteEndUtc);
    const blockerStart = new Date(newEnd.getTime() + 10 * 60_000);
    const blockerEnd = new Date(blockerStart.getTime() + 20 * 60_000);
    const cairoTime = (at: Date) => new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(at);
    const blockerDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(blockerStart);
    const originalClient = await pool.request().input('id', sql.Int, bookingId)
      .query('SELECT ClientID FROM dbo.Bookings WHERE BookingID=@id');
    const blocker = await pool.request()
      .input('clientId', sql.Int, Number(originalClient.recordset[0].ClientID))
      .input('empId', sql.Int, empId)
      .input('branchId', sql.Int, branchId)
      .input('workDate', sql.Date, blockerDate)
      .input('startTime', sql.VarChar(8), cairoTime(blockerStart))
      .input('endTime', sql.VarChar(8), cairoTime(blockerEnd))
      .input('startUtc', sql.DateTime2, blockerStart)
      .input('endUtc', sql.DateTime2, blockerEnd)
      .input('code', sql.NVarChar(40), 'QA-ADD-' + crypto.randomBytes(5).toString('hex'))
      .input('userId', sql.Int, actor.actorUserId)
      .query(
        'INSERT INTO dbo.Bookings ' +
        '(ClientID, AssignedEmpID, BookingDate, StartTime, EndTime, Status, Source, ' +
        'BookingCode, CreatedByUserID, BranchID, PublicWorkDate, PublicDayOffset, AbsoluteStartUtc, AbsoluteEndUtc) ' +
        'OUTPUT INSERTED.BookingID VALUES ' +
        '(@clientId, @empId, @workDate, @startTime, @endTime, N\'confirmed\', N\'operations\', ' +
        '@code, @userId, @branchId, @workDate, 0, @startUtc, @endUtc)'
      );
    const blockerId = Number(blocker.recordset[0]?.BookingID);
    try {
      const blocked = await previewAddon(addonActor);
      check(!blocked.available, 'Future confirmed booking blocks extra time');
      const attempted = await reserveAddon({ ...addonActor, expectedEndAt: blocked.expectedEndAt });
      check(!attempted.ok && attempted.status === 409, 'Commit also protects the next booking');
      const afterRejected = await pool.request().input('bid', sql.Int, bookingId)
        .query('SELECT COUNT(*) AS n FROM dbo.BookingServices WHERE BookingID=@bid');
      check(Number(afterRejected.recordset[0]?.n) === beforeCount + 1,
        'Rejected addon creates no additional service lines');
      // Cashier-assisted add-on transfer, isolated SQL and real scheduling.
      const {
        requestAddonTransfer, listPendingAddonTransfers, getTransferAlternatives, assignAddonTransfer,
      } = await import('../../src/lib/booking/addonTransfer');
      let transferRequestId: number | null = null;
      try {
        const transfer = await requestAddonTransfer({
          bookingId, originalEmpId: empId, tenantId, proId: service.serviceId,
        });
        transferRequestId = transfer.requestId;
        check(!transfer.existing, 'Blocked service produces a fresh cashier assistance request');
        const replayTransfer = await requestAddonTransfer({
          bookingId, originalEmpId: empId, tenantId, proId: service.serviceId,
        });
        check(replayTransfer.existing && replayTransfer.requestId === transferRequestId,
          'Duplicate employee transfer request reuses pending record');
        const inbox = await listPendingAddonTransfers({ branchId, tenantId });
        check(inbox.some(r => r.requestId === transferRequestId),
          'Only tenant-owned branch inbox exposes pending transfer');
        check(!(await listPendingAddonTransfers({ branchId: branchId + 90000, tenantId }))
          .some(r => r.requestId === transferRequestId),
          'Other branches do not see a transfer request');
        const alternatives = await getTransferAlternatives({
          requestId: transferRequestId, branchId, tenantId,
        });
        const candidate = alternatives.alternatives.find(x => x.empId === altEmpId);
        check(candidate, 'Alternate staging barber has a free service-sized slot');
        const originalEndBefore = await pool.request().input('bid', sql.Int, bookingId)
          .query('SELECT AbsoluteEndUtc FROM dbo.Bookings WHERE BookingID=@bid');
        const expectedOriginalEnd = new Date(originalEndBefore.recordset[0].AbsoluteEndUtc).getTime();
        const approvals = await Promise.allSettled([
          assignAddonTransfer({
            requestId: transferRequestId, assignedEmpId: altEmpId,
            proposedStartAt: candidate.startAt, tenantId, branchId,
          }),
          assignAddonTransfer({
            requestId: transferRequestId, assignedEmpId: altEmpId,
            proposedStartAt: candidate.startAt, tenantId, branchId,
          }),
        ]);
        check(approvals.filter(x => x.status === 'fulfilled').length === 1 &&
          approvals.filter(x => x.status === 'rejected').length === 1,
          'Concurrent cashier approvals produce one assigned service only');
        const counted = await pool.request()
          .input('bid', sql.Int, bookingId).input('emp', sql.Int, altEmpId)
          .input('pro', sql.Int, service.serviceId)
          .query('SELECT COUNT(*) AS n FROM dbo.BookingServices WHERE BookingID=@bid AND EmpID=@emp AND ProID=@pro');
        check(Number(counted.recordset[0].n) === 1,
          'Only extra service line is booked to the alternate barber');
        const originalStillSame = await pool.request().input('bid', sql.Int, bookingId)
          .query('SELECT AbsoluteEndUtc FROM dbo.Bookings WHERE BookingID=@bid');
        check(new Date(originalStillSame.recordset[0].AbsoluteEndUtc).getTime() === expectedOriginalEnd,
          'Original barber appointment end remains unchanged');
        const { assertEmployeeIntervalAvailable, ScheduleConflictError } =
          await import('../../src/lib/scheduleIntegrity');
        let occupancyBlocked = false;
        try {
          await assertEmployeeIntervalAvailable({
            empId: altEmpId, branchId, operationalDate: blockerDate,
            startAt: new Date(candidate.startAt), endAt: new Date(candidate.endAt),
          });
        } catch (e) { occupancyBlocked = e instanceof ScheduleConflictError; }
        check(occupancyBlocked, 'Canonical booking engine protects the alternate barber slot');
        const assignedHandoff = await upsertEmployeeHandoff({
          bookingId, empId, tenantId,
          services: [{ proId: service.serviceId, qty: beforeCount + 2, source: 'booked' }],
        });
        check(assignedHandoff.ok, 'Approved extra service is eligible for cashier handoff');
        if (assignedHandoff.ok) {
          try {
            const cart = await claimHandoffForPos({
              handoffId: assignedHandoff.handoffId, branchId, tenantId,
              userId: actor.actorUserId,
            });
            check(cart.ok && cart.lines.some(line =>
              line.ProID === service.serviceId && line.EmpID === altEmpId && line.Qty === 1),
              'POS separates original and alternate barber commissions');
          } finally {
            await pool.request().input('id', sql.Int, assignedHandoff.handoffId)
              .query('DELETE FROM dbo.TblBookingCashierHandoff WHERE HandoffID=@id');
          }
        }
        console.log('SALON_ADDON_CASHIER_TRANSFER_STAGING_PASS');
      } finally {
        if (transferRequestId) {
          await pool.request().input('id', sql.Int, transferRequestId)
            .query(
              "IF OBJECT_ID(N'dbo.TblBookingAddonTransferRequest',N'U') IS NOT NULL " +
              "DELETE FROM dbo.TblBookingAddonTransferRequest WHERE RequestID=@id"
            );
        }
      }
    } finally {
      await pool.request().input('bid', sql.Int, blockerId)
        .query('DELETE FROM dbo.BookingServices WHERE BookingID=@bid; DELETE FROM dbo.Bookings WHERE BookingID=@bid');
    }
    console.log('SALON_STAFF_ADDON_E2E_STAGING_PASS');

    // Public cancellation releases the previously moved appointment and leaves a
    // single cancelled booking with no outbound customer or team notification.
    const cancelled = await cancelPublicBooking({
      code: String(created.body.booking.code),
      phone: SMOKE_PHONE,
      tenantId,
      reasonCode: 'customer_changed_plans',
      idempotencyKey: REQUEST_KEY + '-CANCEL',
      suppressNotification: true,
    });
    check(cancelled.httpStatus === 200 && cancelled.body.cancellation.status === 'cancelled', 'Customer cancellation succeeded');
    const cancelledPersisted = await pool.request().input('bookingId', sql.Int, bookingId)
      .query('SELECT Status, CancelledAt, BranchID FROM dbo.Bookings WHERE BookingID=@bookingId');
    check(
      String(cancelledPersisted.recordset[0]?.Status).toLowerCase() === 'cancelled'
      && cancelledPersisted.recordset[0]?.CancelledAt != null,
      'Cancellation persisted on the original booking',
    );
    check(cancelledPersisted.recordset[0]?.BranchID === branchId, 'Cancellation stayed inside the salon');
    const cancelReplay = await cancelPublicBooking({
      code: String(created.body.booking.code),
      phone: SMOKE_PHONE,
      tenantId,
      idempotencyKey: REQUEST_KEY + '-CANCEL',
      suppressNotification: true,
    });
    check(cancelReplay.body.cancellation.alreadyCancelled === true, 'Repeat cancellation does not mutate again');
    console.log('SALON_BOOKING_LIFECYCLE_E2E_STAGING_PASS');
    const { runHandoffRecoveryStaging } =
      await import('./salon-handoff-recovery-staging');
    await runHandoffRecoveryStaging({
      pool, tenantId, branchId, empId, originalBookingId: bookingId,
      actorUserId: actor.actorUserId,
      serviceId: service.serviceId, servicePrice: service.price,
    });
    console.log('SALON_BOOKING_E2E_STAGING_PASS');
  } finally {
    if (tenantCode) {
      await assertStaging(pool);
      // These idempotency tables are keyed by request ID, not TenantId. Clean
      // only the synthetic keys from this run before the tenant-owned purge.
      for (const [table, key] of [
        ['TblPublicBookingCreateRequest', REQUEST_KEY],
        ...(attributionMode ? [['TblPublicBookingCreateRequest', WRONG_TENANT_KEY] as const] : []),
        ['TblPublicBookingRescheduleRequest', REQUEST_KEY + '-MOVE'],
        ['TblPublicBookingCancelRequest', REQUEST_KEY + '-CANCEL'],
      ] as const) {
        try {
          await pool.request().input('key', sql.NVarChar(128), key)
            .query(`DELETE FROM dbo.[${table}] WHERE IdempotencyKey=@key`);
        } catch (err) {
          console.error('Idempotency cleanup warning:', table, err instanceof Error ? err.message : String(err));
        }
      }
      const { purgeSmokeTenant } = await import('./smokeTenantPurge');
      await purgeSmokeTenant(pool, tenantCode);
      const leftover = await pool.request().input('code', sql.NVarChar(64), tenantCode)
        .query('SELECT COUNT(*) AS count FROM dbo.Tenant WHERE Code=@code');
      check(Number(leftover.recordset[0].count) === 0, 'Synthetic salon cleaned completely');
      if (attributionMode) {
        const residue = await pool.request().input('a',sql.NVarChar(128),REQUEST_KEY).input('b',sql.NVarChar(128),WRONG_TENANT_KEY)
          .query('SELECT COUNT(*) AS n FROM dbo.TblPublicBookingCreateRequest WHERE IdempotencyKey IN (@a,@b)');
        check(Number(residue.recordset[0].n) === 0, 'Synthetic create idempotency rows cleaned');
      }
    }
    await closeSmokePool(pool);
    if (!booked && process.env.BOOKING_ATTRIBUTION_STAGING_PLAN_ONLY !== '1') console.error('SALON_BOOKING_E2E_STAGING_INCOMPLETE');
  }
}
// This is a one-off CLI smoke, not a persistent server. Explicitly terminate
// after verified tenant cleanup and bounded pool close; Node/Next may hold open
// background handles even when all booking and cleanup assertions have passed.
void main().then(
  () => {
    console.log('SALON_BOOKING_E2E_STAGING_EXIT_OK');
    process.exit(0);
  },
  (err: unknown) => {
    console.error('SALON_BOOKING_E2E_STAGING_FAIL:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
