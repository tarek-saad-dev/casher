import 'server-only';
import { getPool, sql } from '@/lib/db';
import { getPartnersManagementFeePercent } from '@/lib/reports/monthlyFinancialEquations';

/**
 * Effective-dated management fee for the partner settlement.
 *
 * The fee is a commercial term between the partners, so it lives in
 * `dbo.TblBranchPartnerManagementFee` (db/migrations/add-branch-partner-management-fee.sql) instead of
 * a constant. A row with BranchID NULL applies to every branch that has no row of its own; the newest
 * row covering the report date wins.
 *
 * With no row, or with the table not migrated yet, the resolver returns the rule the code shipped
 * with (5%, and 10% from December 2026). That fallback is the reason this module can ship before the
 * migration is applied: nothing changes until somebody sets a period on purpose.
 */

export type PartnersManagementFeePeriod = {
  managementFeeId: number;
  branchId: number | null;
  feePercent: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  notes: string | null;
};

export type PartnersManagementFeeResolution = {
  readonly year: number;
  readonly month: number;
  readonly on: string;
  readonly feePercent: number;
  /** `configured` when a row covers the date, `rule` when the built-in rule answered. */
  readonly source: 'configured' | 'rule';
  readonly periodId: number | null;
  readonly branchId: number | null;
  /** Present when the table could not be read; the rule answered instead. */
  readonly note: string | null;
};

export class PartnersManagementFeeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PartnersManagementFeeError';
    this.code = code;
  }
}

function mapPeriod(row: Record<string, unknown>): PartnersManagementFeePeriod {
  const from = row.EffectiveFrom;
  const to = row.EffectiveTo;
  return {
    managementFeeId: Number(row.ManagementFeeID),
    branchId: row.BranchID == null ? null : Number(row.BranchID),
    feePercent: Number(row.FeePercent),
    effectiveFrom: from instanceof Date ? from.toISOString().slice(0, 10) : String(from).slice(0, 10),
    effectiveTo:
      to == null
        ? null
        : to instanceof Date
          ? to.toISOString().slice(0, 10)
          : String(to).slice(0, 10),
    notes: row.Notes == null ? null : String(row.Notes),
  };
}

/** First day of the report month: the date the fee is resolved on. */
export function feeResolutionDate(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
}

function isMissingTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Invalid object name|does not exist|Invalid object/i.test(message);
}

async function findPeriod(
  branchId: number,
  on: string,
): Promise<PartnersManagementFeePeriod | null> {
  const db = await getPool();
  const result = await db
    .request()
    .input('branchId', sql.Int, branchId)
    .input('on', sql.Date, on)
    .query(`
      SELECT TOP 1
        ManagementFeeID, BranchID, FeePercent, EffectiveFrom, EffectiveTo, Notes
      FROM dbo.TblBranchPartnerManagementFee
      WHERE EffectiveFrom <= @on
        AND (EffectiveTo IS NULL OR EffectiveTo >= @on)
        AND (BranchID = @branchId OR BranchID IS NULL)
      ORDER BY CASE WHEN BranchID = @branchId THEN 0 ELSE 1 END, EffectiveFrom DESC, ManagementFeeID DESC
    `);
  const row = result.recordset[0];
  return row ? mapPeriod(row as Record<string, unknown>) : null;
}

/**
 * The fee percent for a branch and report month, with the rule as fallback.
 * Never throws: a missing table or a read error answers with the rule and says so.
 */
export async function resolvePartnersManagementFee(
  branchId: number,
  year: number,
  month: number,
): Promise<PartnersManagementFeeResolution> {
  const on = feeResolutionDate(year, month);
  const rulePercent = getPartnersManagementFeePercent(year, month);
  try {
    const period = await findPeriod(branchId, on);
    if (period) {
      return {
        year,
        month,
        on,
        feePercent: period.feePercent,
        source: 'configured',
        periodId: period.managementFeeId,
        branchId: period.branchId,
        note: null,
      };
    }
    return { year, month, on, feePercent: rulePercent, source: 'rule', periodId: null, branchId: null, note: null };
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    return {
      year,
      month,
      on,
      feePercent: rulePercent,
      source: 'rule',
      periodId: null,
      branchId: null,
      note: 'جدول رسوم الإدارة غير موجود بعد — بيتم استخدام القاعدة المكتوبة في الكود',
    };
  }
}

/**
 * The fee for a report, and never a reason for the report to fail.
 *
 * The report is money a partner reads; a failed lookup of the fee table must not turn it into a 500.
 * The rule answers instead, with a note saying the lookup failed, and the fee endpoint (which exists to
 * show the fee itself) keeps the strict version so a real database problem is visible there.
 */
export async function resolvePartnersManagementFeeOrRule(
  branchId: number,
  year: number,
  month: number,
): Promise<PartnersManagementFeeResolution> {
  try {
    return await resolvePartnersManagementFee(branchId, year, month);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    console.error('[partnerManagementFee] falling back to the rule:', message);
    return {
      year,
      month,
      on: feeResolutionDate(year, month),
      feePercent: getPartnersManagementFeePercent(year, month),
      source: 'rule',
      periodId: null,
      branchId: null,
      note: 'تعذر قراءة جدول رسوم الإدارة — تم استخدام القاعدة المكتوبة في الكود',
    };
  }
}

/** Every period for a branch plus the global ones, newest first. Used by the read tool. */
export async function listPartnersManagementFeePeriods(
  branchId: number,
): Promise<{ periods: PartnersManagementFeePeriod[]; tableReady: boolean }> {
  try {
    const db = await getPool();
    const result = await db
      .request()
      .input('branchId', sql.Int, branchId)
      .query(`
        SELECT ManagementFeeID, BranchID, FeePercent, EffectiveFrom, EffectiveTo, Notes
        FROM dbo.TblBranchPartnerManagementFee
        WHERE BranchID = @branchId OR BranchID IS NULL
        ORDER BY EffectiveFrom DESC, ManagementFeeID DESC
      `);
    return {
      periods: (result.recordset as Record<string, unknown>[]).map((r) => mapPeriod(r)),
      tableReady: true,
    };
  } catch (error) {
    if (isMissingTable(error)) return { periods: [], tableReady: false };
    throw error;
  }
}

export type SetPartnersManagementFeeInput = {
  branchId: number;
  feePercent: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
  /** Close the period that is open on the day before `effectiveFrom`, so a change is one call. */
  closePrevious?: boolean;
  notes?: string | null;
  userId?: number | null;
};

function assertPercent(feePercent: number): void {
  if (!(feePercent >= 0 && feePercent <= 100)) {
    throw new PartnersManagementFeeError('PARTNER_FEE_PERCENT_INVALID', 'نسبة رسوم الإدارة لازم تكون بين 0 و100');
  }
}

/**
 * Open a fee period. With `closePrevious` (the default when the caller does not say otherwise) the
 * open-ended period that covers the day before is ended on that day, so "10% from March" is one call
 * and never leaves two periods overlapping.
 */
export async function setPartnersManagementFeePeriod(
  input: SetPartnersManagementFeeInput,
): Promise<{ created: PartnersManagementFeePeriod; closed: PartnersManagementFeePeriod | null }> {
  assertPercent(input.feePercent);
  if (input.effectiveTo && input.effectiveTo < input.effectiveFrom) {
    throw new PartnersManagementFeeError('PARTNER_FEE_DATES_INVALID', 'تاريخ الانتهاء قبل البداية');
  }

  const db = await getPool();
  let closed: PartnersManagementFeePeriod | null = null;

  if (input.closePrevious !== false) {
    const dayBefore = new Date(`${input.effectiveFrom}T00:00:00Z`);
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const endOn = dayBefore.toISOString().slice(0, 10);
    const previous = await db
      .request()
      .input('branchId', sql.Int, input.branchId)
      .input('endOn', sql.Date, endOn)
      .query(`
        UPDATE dbo.TblBranchPartnerManagementFee
        SET EffectiveTo = @endOn,
            UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.ManagementFeeID, INSERTED.BranchID, INSERTED.FeePercent,
               INSERTED.EffectiveFrom, INSERTED.EffectiveTo, INSERTED.Notes
        WHERE BranchID = @branchId
          AND EffectiveTo IS NULL
          AND EffectiveFrom <= @endOn
      `);
    const row = previous.recordset[0];
    closed = row ? mapPeriod(row as Record<string, unknown>) : null;
  }

  const inserted = await db
    .request()
    .input('branchId', sql.Int, input.branchId)
    .input('feePercent', sql.Decimal(9, 6), input.feePercent)
    .input('effectiveFrom', sql.Date, input.effectiveFrom)
    .input('effectiveTo', sql.Date, input.effectiveTo ?? null)
    .input('notes', sql.NVarChar(250), input.notes ?? null)
    .input('userId', sql.Int, input.userId ?? null)
    .query(`
      INSERT INTO dbo.TblBranchPartnerManagementFee (
        BranchID, FeePercent, EffectiveFrom, EffectiveTo, Notes, CreatedByUserID
      )
      OUTPUT INSERTED.ManagementFeeID, INSERTED.BranchID, INSERTED.FeePercent,
             INSERTED.EffectiveFrom, INSERTED.EffectiveTo, INSERTED.Notes
      VALUES (@branchId, @feePercent, @effectiveFrom, @effectiveTo, @notes, @userId)
    `);

  return {
    created: mapPeriod(inserted.recordset[0] as Record<string, unknown>),
    closed,
  };
}

/**
 * What `setPartnersManagementFeePeriod` would do, without doing it: the period it would create and
 * the open period it would close.
 */
export async function previewPartnersManagementFeePeriod(
  input: SetPartnersManagementFeeInput,
): Promise<{ wouldCreate: Omit<PartnersManagementFeePeriod, 'managementFeeId'>; wouldClose: PartnersManagementFeePeriod | null }> {
  assertPercent(input.feePercent);
  if (input.effectiveTo && input.effectiveTo < input.effectiveFrom) {
    throw new PartnersManagementFeeError('PARTNER_FEE_DATES_INVALID', 'تاريخ الانتهاء قبل البداية');
  }
  const dayBefore = new Date(`${input.effectiveFrom}T00:00:00Z`);
  dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
  const endOn = dayBefore.toISOString().slice(0, 10);
  const open = await findPeriod(input.branchId, endOn);
  return {
    wouldCreate: {
      branchId: input.branchId,
      feePercent: input.feePercent,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
      notes: input.notes ?? null,
    },
    wouldClose: input.closePrevious !== false && open && open.branchId === input.branchId
      ? { ...open, effectiveTo: endOn }
      : null,
  };
}
