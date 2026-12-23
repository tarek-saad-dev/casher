// No raw snapshot, user-entered reason, or inferred replacement in this projection.
export const invoiceCorrectionAuditSql = `
SELECT TOP (201) CorrectionEventId AS eventId, InvoiceId AS invoiceId,
  BranchId AS originalBranchId, OriginalBusinessDayId AS originalBusinessDayId,
  OriginalShiftId AS originalShiftId,
  CONVERT(varchar(24),OccurredAt,126) + 'Z' AS occurredAt,
  CASE Disposition WHEN N'edit' THEN 'edit' WHEN N'cancel' THEN 'cancel' WHEN N'refund' THEN 'refund' END AS disposition,
  CASE ReasonCode WHEN N'user_correction' THEN 'user_correction' WHEN N'unpaid_cancel' THEN 'unpaid_cancel'
    WHEN N'refund_confirmed' THEN 'refund_confirmed' END AS reasonCode,
  ActorDisplayName AS actorDisplayName, BeforeTotal AS beforeTotal, AfterTotal AS afterTotal,
  ReversalVerified AS reversalVerified, OriginalCashTotal AS originalCashTotal, ResultCashTotal AS resultCashTotal
FROM dbo.TblInvoiceCorrectionEvent
WHERE TenantId=@tenantId AND BranchId=@branchId AND InvoiceType=N'مبيعات'
  AND OccurredAt>=@fromUtc AND OccurredAt<@toUtc
  AND Disposition IN (N'edit',N'cancel',N'refund')
ORDER BY OccurredAt DESC, CorrectionEventId DESC;`;

export function isCorrectionAuditDay(day: string | null): day is string {
  if (!day || !/^20\d\d-\d\d-\d\d$/.test(day)) return false;
  const ms = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10) === day;
}

/** Compute Cairo calendar midnight boundaries, without assuming a fixed UTC offset. */
export function correctionAuditUtcBounds(day: string) {
  if (!isCorrectionAuditDay(day)) return null;
  const fmt = new Intl.DateTimeFormat('en-CA', {timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'});
  const boundary = (date: string) => {
    const mid = Date.parse(date+'T00:00:00Z');
    let lo=mid-12*3600000, hi=mid+12*3600000;
    while (hi-lo>1) { const t=Math.floor((lo+hi)/2); if(fmt.format(t)<date) lo=t; else hi=t; }
    return new Date(hi);
  };
  const next = new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  return { from: boundary(day), to: boundary(next) };
}

export function canReadInvoiceCorrectionAudit(access: {isSuperAdmin:boolean; isPartnerOnly?:boolean; roles:string[]}) {
  return !access.isPartnerOnly && (access.isSuperAdmin || access.roles.some(r=>['owner','super_admin','admin','manager'].includes(r)));
}

type AuditRiskInput = {
  disposition: string; reasonCode?: string|null; reversalVerified?: boolean;
  originalCashTotal?: number|null; resultCashTotal?: number|null;
};
export function invoiceCorrectionRisk(row: AuditRiskInput) {
  // No SAFE replacement without a separately verified typed, reconciled event.
  if (row.disposition==='refund' && row.reasonCode==='refund_confirmed' && row.reversalVerified===true &&
      typeof row.originalCashTotal==='number' && Number.isFinite(row.originalCashTotal) && row.originalCashTotal>0 &&
      row.resultCashTotal===0) return 'SAFE' as const;
  if (row.disposition==='cancel' && (row.reasonCode!=='unpaid_cancel' ||
      (typeof row.originalCashTotal==='number' && row.originalCashTotal>0) ||
      (typeof row.resultCashTotal==='number' && row.resultCashTotal!==0))) return 'DANGER' as const;
  return 'MEDIUM' as const;
}
