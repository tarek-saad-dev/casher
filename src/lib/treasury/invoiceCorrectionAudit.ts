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
  replacementInvoiceId?: number|null; replacementVerified?: boolean;
};
export function invoiceCorrectionRisk(row: AuditRiskInput) {
  // A stale linked replacement must not fall through to the original refund classification.
  if (row.replacementInvoiceId) return row.replacementVerified === true ? 'SAFE' as const : 'DANGER' as const;
  // No SAFE replacement without a separately verified typed, reconciled event.
  if (row.disposition==='refund' && row.reasonCode==='refund_confirmed' && row.reversalVerified===true &&
      typeof row.originalCashTotal==='number' && Number.isFinite(row.originalCashTotal) && row.originalCashTotal>0 &&
      row.resultCashTotal===0) return 'SAFE' as const;
  if (row.disposition==='cancel' && (row.reasonCode!=='unpaid_cancel' ||
      (typeof row.originalCashTotal==='number' && row.originalCashTotal>0) ||
      (typeof row.resultCashTotal==='number' && row.resultCashTotal!==0))) return 'DANGER' as const;
  return 'MEDIUM' as const;
}

/** A durable link is not enough if the exact replacement receipt is no longer live. */
export const invoiceCorrectionAuditWithReplacementSql = invoiceCorrectionAuditSql
  .replace('ReversalVerified AS reversalVerified, OriginalCashTotal AS originalCashTotal, ResultCashTotal AS resultCashTotal',
    `e.ReversalVerified AS reversalVerified, e.OriginalCashTotal AS originalCashTotal, e.ResultCashTotal AS resultCashTotal,
      priorLink.NewInvoiceId AS replacementInvoiceId, CONVERT(bit,CASE WHEN proof.ID IS NOT NULL THEN 1 ELSE 0 END) AS replacementVerified`)
  .replace('FROM dbo.TblInvoiceCorrectionEvent\nWHERE TenantId=@tenantId AND BranchId=@branchId AND InvoiceType=N\'مبيعات\'',
    `FROM dbo.TblInvoiceCorrectionEvent e
    OUTER APPLY (
      SELECT l.NewInvoiceId, l.NewInvoiceType, l.ReconciledCashTotal, l.EvidenceJson
      FROM dbo.TblInvoiceCorrectionReplacement l
      WHERE l.CorrectionEventId=e.CorrectionEventId AND l.TenantId=e.TenantId AND l.BranchId=e.BranchId
    ) priorLink
    OUTER APPLY (
      SELECT TOP (1) cash.ID
      FROM dbo.TblCashMove cash
      JOIN dbo.TblinvServHead h ON h.invID=cash.invID AND h.invType=cash.invType AND h.BranchID=cash.BranchID
      WHERE cash.ID=TRY_CONVERT(int, JSON_VALUE(CASE WHEN ISJSON(priorLink.EvidenceJson)=1 THEN priorLink.EvidenceJson END,'$.newCashMoveId'))
        AND cash.invID=priorLink.NewInvoiceId AND cash.invType=priorLink.NewInvoiceType AND cash.BranchID=e.BranchId
        AND cash.inOut=N'in' AND cash.GrandTolal>0 AND cash.GrandTolal=priorLink.ReconciledCashTotal
        AND h.GrandTotal=priorLink.ReconciledCashTotal AND priorLink.ReconciledCashTotal=e.OriginalCashTotal
        AND ISNULL(cash.IsReversed,0)=0 AND cash.ReversalOfCashMoveId IS NULL
        AND e.Disposition=N'refund' AND e.ReversalVerified=1 AND e.ResultCashTotal=0
        AND 1=(SELECT COUNT(*) FROM dbo.TblCashMove allLegs WHERE allLegs.invID=cash.invID AND allLegs.invType=cash.invType)
        AND NOT EXISTS (
          SELECT 1 FROM dbo.TblInvoiceCorrectionEvent newer
          WHERE newer.TenantId=e.TenantId AND newer.BranchId=e.BranchId
            AND newer.InvoiceId=priorLink.NewInvoiceId AND newer.InvoiceType=priorLink.NewInvoiceType
        )
    ) proof
    WHERE e.TenantId=@tenantId AND e.BranchId=@branchId AND e.InvoiceType=N'مبيعات'`);
