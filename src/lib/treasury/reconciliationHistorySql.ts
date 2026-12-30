/** The legacy treasury close table is not guaranteed to have derived or audit columns.
 * Scope authority is the signed branch's business-day row, never an untrusted query parameter.
 */
export type ReconciliationHistoryColumns = {
  closedAt: boolean;
  branchId: boolean;
  isActive: boolean;
};

export type ReconciliationHistoryFilter = { newDay: string | null; shiftMoveId: number | null };

const REQUIRED_COLUMNS = ['ID','NewDay','ShiftMoveID','PaymentMethodID','SystemAmount','CountedAmount','Notes','ClosedByUserID'];

/** The caller obtains this metadata via the same SQL identity that reads the table.
 * A missing/inaccessible table must not be treated as an empty financial report.
 */
export function readReconciliationHistoryColumns(rows: ReadonlyArray<{name: string}>): ReconciliationHistoryColumns {
  const names = new Set(rows.map(row => row.name));
  if (!REQUIRED_COLUMNS.every(name => names.has(name))) {
    throw new Error('Treasury reconciliation schema unavailable');
  }
  return { closedAt:names.has('ClosedAt'), branchId:names.has('BranchID'), isActive:names.has('IsActive') };
}

export function validateReconciliationHistoryFilter(params: URLSearchParams): ReconciliationHistoryFilter | null {
  const days=params.getAll('newDay'), shifts=params.getAll('shiftMoveId');
  if(days.length>1 || shifts.length>1) return null;
  const day=days[0] ?? null;
  if(day!==null) {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day) || day<'1900-01-01') return null;
    const parsed=new Date(day+'T00:00:00Z');
    if(Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10)!==day) return null;
  }
  const shift=shifts[0] ?? null;
  if(shift!==null && (!/^[1-9]\d*$/.test(shift) || Number(shift)>2147483647)) return null;
  return {newDay:day,shiftMoveId:shift===null?null:Number(shift)};
}

/** All interpolated expressions are constants chosen by metadata/validated filter presence.
 * An unavailable real ClosedAt is returned as null, not inferred from the business date or shift.
 */
export function buildReconciliationHistorySql(columns: ReconciliationHistoryColumns, filter: ReconciliationHistoryFilter): string {
  const where=['nd.BranchID = @branchId'];
  if(columns.branchId) where.push('(r.BranchID IS NULL OR r.BranchID = nd.BranchID)');
  if(columns.isActive) where.push('r.IsActive = 1');
  if(filter.newDay!==null) where.push('nd.NewDay = @newDay');
  if(filter.shiftMoveId!==null) where.push('r.ShiftMoveID = @shiftMoveId');
  return `
    SELECT
      r.ID,
      r.NewDay,
      nd.NewDay AS DayDate,
      r.ShiftMoveID,
      CASE WHEN r.ShiftMoveID IS NOT NULL AND sm.ID IS NULL THEN 1 ELSE 0 END AS InvalidShiftLink,
      CASE WHEN (SELECT COUNT(*) FROM dbo.Location l WHERE l.LegacyBranchId = nd.BranchID) = 1
        AND EXISTS (SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId = nd.BranchID AND l.TenantId = @tenantId AND l.Status = N'active')
        THEN 0 ELSE 1 END AS InvalidTenantLink,
      s.ShiftName,
      r.PaymentMethodID,
      pm.PaymentMethod,
      r.SystemAmount,
      r.CountedAmount,
      (r.CountedAmount - r.SystemAmount) AS VarianceAmount,
      r.Notes,
      r.ClosedByUserID,
      u.UserName AS ClosedByUserName,
      ${columns.closedAt?'r.ClosedAt':'CAST(NULL AS datetime2)'} AS ClosedAt
    FROM [dbo].[TblTreasuryCloseRecon] r
    INNER JOIN [dbo].[TblNewDay] nd ON r.NewDay = nd.ID
    INNER JOIN [dbo].[TblPaymentMethods] pm ON r.PaymentMethodID = pm.PaymentID
    INNER JOIN [dbo].[TblUser] u ON r.ClosedByUserID = u.UserID
    LEFT JOIN [dbo].[TblShiftMove] sm ON r.ShiftMoveID = sm.ID AND sm.BranchID = nd.BranchID AND sm.BusinessDayID = nd.ID
    LEFT JOIN [dbo].[TblShift] s ON sm.ShiftID = s.ShiftID
    WHERE ${where.join(' AND ')}
    ORDER BY ${columns.closedAt?'r.ClosedAt DESC, ':''}nd.NewDay DESC, r.ID DESC
  `;
}
