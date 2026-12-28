/**
 * Preparatory member-only idempotency receipt, NOT a reschedule endpoint.
 * All operations are on the caller's current SERIALIZABLE transaction. No DDL,
 * no autonomous claim and no post-commit receipt update. The caller must first
 * authenticate the offer and eventually prove the complete move guard,
 * scheduling and financial evidence. Never wire this helper alone to a route.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { isBusinessDateString } from '@/lib/booking/domain/BusinessDate';
import { readMemberRescheduleLockedSource } from './memberRescheduleLockedSource';

type ApprovedTarget = {
  /** Digest from a server-authenticated offer, NOT a client assertion. */
  offerFingerprint: string;
  branchCode: string;
  barberId: number;
  workDate: string;
  dayOffset: 0 | 1;
  startMs: number;
  endMs: number;
};
type Receipt = Omit<ApprovedTarget, 'offerFingerprint'> & { bookingCode: string };
type LockedSource = NonNullable<Awaited<ReturnType<typeof readMemberRescheduleLockedSource>>>;
type Claim =
  | { kind: 'replay'; receipt: Receipt }
  | { kind: 'claimed'; complete: () => Promise<Receipt> };

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const positiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const validEpoch = (n: unknown): n is number => positiveInt(n) && n <= 8_640_000_000_000_000;

function terms(source: LockedSource): string {
  // The same lines/service prices and durations must survive the actual move.
  // Employee can change via the scheduled operation and is checked separately.
  return sha(source.serviceRows.map(r => [
    r.lineId, r.serviceId, r.quantity, r.price, r.durationMinutes,
  ]));
}

function exactReceipt(value: unknown, expected: Receipt): boolean {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return r.bookingCode === expected.bookingCode && r.branchCode === expected.branchCode &&
    r.barberId === expected.barberId && r.workDate === expected.workDate &&
    r.dayOffset === expected.dayOffset && r.startMs === expected.startMs && r.endMs === expected.endMs;
}

async function assertReceiptSchema(tx: Transaction) {
  // Metadata-only, require canonical columns and a usable unique key. A missing
  // or inconsistent table is a deployment precondition, never repaired here.
  const ready = await new sql.Request(tx).query<{ Ready: number }>(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.TblPublicBookingRescheduleRequest',N'U') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblPublicBookingRescheduleRequest',N'IdempotencyKey')=256
      AND COL_LENGTH(N'dbo.TblPublicBookingRescheduleRequest',N'RequestFingerprint')=64
      AND COL_LENGTH(N'dbo.TblPublicBookingRescheduleRequest',N'BookingCode')=64
      AND COL_LENGTH(N'dbo.TblPublicBookingRescheduleRequest',N'Status')=48
      AND COL_LENGTH(N'dbo.TblPublicBookingRescheduleRequest',N'ResponseJson')=-1
      AND COL_LENGTH(N'dbo.TblPublicBookingRescheduleRequest',N'LastErrorCode') IS NOT NULL
      AND COL_LENGTH(N'dbo.TblPublicBookingRescheduleRequest',N'CompletedAt') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM sys.indexes i
        JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
        JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
        WHERE i.object_id=OBJECT_ID(N'dbo.TblPublicBookingRescheduleRequest',N'U')
          AND i.is_unique=1 AND i.is_disabled=0 AND i.is_hypothetical=0 AND i.has_filter=0
          AND ic.key_ordinal=1 AND c.name=N'IdempotencyKey'
          AND NOT EXISTS (
            SELECT 1 FROM sys.index_columns extra
            WHERE extra.object_id=i.object_id AND extra.index_id=i.index_id AND extra.key_ordinal>1
          )
      ) THEN 1 ELSE 0 END AS Ready
  `);
  if (ready.recordset[0]?.Ready !== 1) throw Error('RECEIPT_SCHEMA_REQUIRED');
}

/**
 * Claim within an existing SERIALIZABLE transaction. The returned completion
 * callback is bound to that very transaction and re-reads the actual locked
 * booking before completing the receipt. Dispose/rollback on any error.
 *
 * A replay is returned only while the exact resulting booking remains current.
 * The canonical caller additionally revalidates current lifecycle and claims.
 */
export async function claimMemberRescheduleReceipt(
  tx: Transaction, sessionToken: unknown, bookingCode: unknown,
  requestKey: unknown, approved: ApprovedTarget,
): Promise<Claim> {
  if (typeof requestKey !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(requestKey) ||
      !approved || typeof approved.offerFingerprint !== 'string' ||
      !/^[0-9a-f]{64}$/.test(approved.offerFingerprint) ||
      typeof approved.branchCode !== 'string' || !approved.branchCode ||
      !positiveInt(approved.barberId) || !isBusinessDateString(approved.workDate) ||
      (approved.dayOffset !== 0 && approved.dayOffset !== 1) ||
      !validEpoch(approved.startMs) || !validEpoch(approved.endMs) ||
      approved.endMs <= approved.startMs) throw Error('OFFER_INVALID');

  // Snapshot the trusted exact offer before any await.
  const offer = Object.freeze({
    offerFingerprint: approved.offerFingerprint, branchCode: approved.branchCode,
    barberId: approved.barberId, workDate: approved.workDate, dayOffset: approved.dayOffset,
    startMs: approved.startMs, endMs: approved.endMs,
  });
  const source = await readMemberRescheduleLockedSource(tx, sessionToken, bookingCode);
  if (!source) throw Error('NOT_AUTHORIZED');
  const expected: Receipt = Object.freeze({
    bookingCode: source.booking.bookingCode, branchCode: offer.branchCode,
    barberId: offer.barberId, workDate: offer.workDate, dayOffset: offer.dayOffset,
    startMs: offer.startMs, endMs: offer.endMs,
  });

  // Same account+tenant+operation+request key: reuse on another booking or offer
  // is a conflict. No raw supplied key, phone, session or customer data stored.
  const key = 'member-reschedule-v1:' + sha([
    source.owner.tenantId, source.owner.accountId, requestKey,
  ]);
  const fingerprint = sha([
    'member-reschedule-v1', source.owner.tenantId, source.owner.accountId,
    source.owner.clientId, source.booking.bookingId, expected, offer.offerFingerprint,
  ]);
  await assertReceiptSchema(tx);

  const existing = await new sql.Request(tx).input('key', sql.NVarChar(128), key)
    .query<{ RequestFingerprint: string; BookingCode: string; Status: string; ResponseJson: string | null }>(`
      SELECT TOP (2) RequestFingerprint,BookingCode,Status,ResponseJson
      FROM dbo.TblPublicBookingRescheduleRequest WITH (UPDLOCK,HOLDLOCK)
      WHERE IdempotencyKey=@key
    `);
  if (existing.recordset.length > 1) throw Error('RECEIPT_SCHEMA_REQUIRED');
  if (existing.recordset.length === 1) {
    const row = existing.recordset[0];
    if (row.RequestFingerprint !== fingerprint || row.BookingCode !== expected.bookingCode) {
      throw Error('IDEMPOTENCY_CONFLICT');
    }
    if (row.Status !== 'COMPLETED' || !row.ResponseJson) throw Error('RECEIPT_UNPROVEN');
    let stored: unknown;
    try { stored = JSON.parse(row.ResponseJson); } catch { throw Error('RECEIPT_UNPROVEN'); }
    if (!exactReceipt(stored, expected)) throw Error('RECEIPT_UNPROVEN');
    const current=source.booking;
    const storedTerms=(stored as Record<string,unknown>).retainedTermsFingerprint;
    if(typeof storedTerms!=='string'||storedTerms!==terms(source)||
       current.status!=='confirmed'||current.branchCode!==expected.branchCode||
       current.employeeId!==expected.barberId||current.workDate!==expected.workDate||
       current.dayOffset!==expected.dayOffset||current.startMs!==expected.startMs||current.endMs!==expected.endMs||
       source.serviceRows.some(row=>row.employeeId!==expected.barberId))throw Error('REPLAY_STALE');
    return { kind: 'replay', receipt: expected };
  }

  if (source.booking.status !== 'confirmed' || source.booking.branchCode !== offer.branchCode ||
      !validEpoch(source.booking.startMs) || !validEpoch(source.booking.endMs) ||
      source.booking.endMs - source.booking.startMs !== offer.endMs - offer.startMs ||
      (source.booking.startMs === offer.startMs && source.booking.employeeId === offer.barberId)) {
    throw Error('MOVE_RESULT_NOT_PROVEN');
  }
  const originalTerms = terms(source);
  const inserted = await new sql.Request(tx)
    .input('key', sql.NVarChar(128), key)
    .input('fingerprint', sql.Char(64), fingerprint)
    .input('code', sql.NVarChar(32), expected.bookingCode)
    .query(`
      INSERT INTO dbo.TblPublicBookingRescheduleRequest(IdempotencyKey,RequestFingerprint,BookingCode,Status)
      VALUES(@key,@fingerprint,@code,N'PENDING')
    `);
  if (inserted.rowsAffected[0] !== 1) throw Error('RECEIPT_UNPROVEN');

  let completionStarted = false;
  return { kind: 'claimed', complete: async () => {
    if (completionStarted) throw Error('RECEIPT_UNPROVEN');
    completionStarted = true;
    const actual = await readMemberRescheduleLockedSource(tx, sessionToken, expected.bookingCode);
    if (!actual || actual.owner.tenantId !== source.owner.tenantId ||
        actual.owner.accountId !== source.owner.accountId || actual.owner.clientId !== source.owner.clientId ||
        actual.booking.bookingId !== source.booking.bookingId || actual.booking.status !== 'confirmed' ||
        actual.booking.branchId !== source.booking.branchId || actual.booking.branchCode !== offer.branchCode ||
        actual.booking.employeeId !== offer.barberId || actual.booking.workDate !== offer.workDate ||
        actual.booking.dayOffset !== offer.dayOffset || actual.booking.startMs !== offer.startMs ||
        actual.booking.endMs !== offer.endMs || terms(actual) !== originalTerms ||
        actual.serviceRows.some(row => row.employeeId !== offer.barberId)) throw Error('MOVE_RESULT_NOT_PROVEN');

    const finished = await new sql.Request(tx)
      .input('key', sql.NVarChar(128), key)
      .input('fingerprint', sql.Char(64), fingerprint)
      .input('code', sql.NVarChar(32), expected.bookingCode)
      .input('response', sql.NVarChar(sql.MAX), JSON.stringify({...expected,retainedTermsFingerprint:originalTerms}))
      .query(`
        UPDATE dbo.TblPublicBookingRescheduleRequest
        SET Status=N'COMPLETED',ResponseJson=@response,CompletedAt=SYSUTCDATETIME(),LastErrorCode=NULL
        WHERE IdempotencyKey=@key AND RequestFingerprint=@fingerprint
          AND BookingCode=@code AND Status=N'PENDING'
      `);
    if (finished.rowsAffected[0] !== 1) throw Error('RECEIPT_UNPROVEN');
    return expected;
  } };
}
