import type {ConnectionPool,Transaction} from 'mssql';
import sql from 'mssql';

/** Aggregate-only reconciliation. Never mutate invoices, balances or rewards.
 * Reversed sources can be absent; earned allocations are immutable.
 * Do not infer available coin balance from referral awards. */
export async function auditDynamicReferralLedger(executor:ConnectionPool|Transaction){
 // mssql's Request has one overload per executor kind, not one for the union;
 // both kinds are accepted at runtime.
 const request=new sql.Request(executor as ConnectionPool);
 const result=await request.query(`
 SELECT
 (SELECT COUNT_BIG(*) FROM dbo.ReferralProgramAllocation a
 JOIN dbo.TblReferralVisitClaim c ON c.TenantId=a.TenantId AND c.ClaimID=a.ClaimID
 JOIN dbo.ReferralProgramDraftVersion d ON d.TenantId=a.TenantId AND d.ProgramId=a.ProgramId AND d.Version=a.ProgramVersion
 JOIN dbo.ReferralProgramLifecycleEvent e ON e.TenantId=a.TenantId AND e.ProgramId=a.ProgramId AND e.Revision=a.LifecycleRevision
 WHERE c.ReferrerClientID<>a.ReferrerClientID OR c.FirstPaidInvID IS NULL OR c.FirstPaidInvID<>a.InvoiceID
 OR c.FirstPaidInvType IS NULL OR c.FirstPaidInvType<>N'مبيعات' OR c.Status NOT IN(N'APPLIED',N'REVERSED')
 OR e.ProgramVersion<>a.ProgramVersion OR e.State<>N'APPROVED'
 OR TRY_CONVERT(INT,JSON_VALUE(CASE WHEN ISJSON(d.RulesJson)=1 THEN d.RulesJson ELSE N'{}' END,'$.friendDiscountBps')) IS NULL
 OR (c.Status=N'APPLIED' AND NOT EXISTS(
 SELECT 1 FROM dbo.TblinvServHead h JOIN dbo.Location l ON l.LegacyBranchId=h.BranchID AND l.TenantId=a.TenantId
 WHERE h.invID=a.InvoiceID AND h.invType=N'مبيعات' AND h.ClientID=c.ReferredClientID
 AND h.Dis*100=TRY_CONVERT(INT,JSON_VALUE(CASE WHEN ISJSON(d.RulesJson)=1 THEN d.RulesJson ELSE N'{}' END,'$.friendDiscountBps'))
 AND ISNULL(h.isActive,N'no')=N'no' AND h.GrandTotal>0 AND h.Payment>=h.GrandTotal AND ISNULL(h.PayDue,0)<=0
 AND (SELECT COALESCE(SUM(p.PayValue),0) FROM dbo.TblinvServPayment p WHERE p.invID=h.invID AND p.invType=h.invType)=h.GrandTotal
 ))) InvalidDynamicSource,
 (SELECT COUNT_BIG(*) FROM dbo.ReferralProgramAllocation a WHERE
 (a.RewardUnit=N'VOUCHER_BPS' AND (SELECT COUNT_BIG(*) FROM dbo.TblReferralDiscountVoucher v
 WHERE v.TenantId=a.TenantId AND v.ClaimID=a.ClaimID AND v.AllocationClaimID=a.ClaimID AND v.ReferrerClientID=a.ReferrerClientID AND v.DiscountPercent*100=a.AwardUnits)<>1)
 OR (a.RewardUnit<>N'VOUCHER_BPS' AND EXISTS(SELECT 1 FROM dbo.TblReferralDiscountVoucher v WHERE v.TenantId=a.TenantId AND v.ClaimID=a.ClaimID))) InvalidDynamicVoucher,
 (SELECT COUNT_BIG(*) FROM dbo.TblLoyaltyPointLedger p WHERE p.IdempotencyKey LIKE N'REFERRAL-ALLOC-%'
 AND NOT EXISTS(SELECT 1 FROM dbo.ReferralProgramAllocation a
 WHERE a.RewardUnit=N'COINS' AND a.AwardUnits>0
 AND p.IdempotencyKey=N'REFERRAL-ALLOC-'+LOWER(CONVERT(NVARCHAR(36),a.TenantId))+N'-'+CONVERT(NVARCHAR(20),a.ClaimID))) UnexpectedCoinPosting,
 (SELECT COUNT_BIG(*) FROM (
 SELECT TenantId,ClientID,SUM(Earned) Earned,SUM(Spent) Spent FROM (
 SELECT TenantId,ReferrerClientID ClientID,SUM(CONVERT(DECIMAL(38,0),AwardUnits)) Earned,CONVERT(DECIMAL(38,0),0) Spent
 FROM dbo.ReferralProgramAllocation WHERE RewardUnit=N'CREDIT_MINOR' GROUP BY TenantId,ReferrerClientID
 UNION ALL
 SELECT s.TenantId,s.ClientID,CONVERT(DECIMAL(38,0),0),SUM(CONVERT(DECIMAL(38,0),s.AmountMinor))
 FROM dbo.ReferralProgramCreditSpend s WHERE NOT EXISTS(
 SELECT 1 FROM dbo.ReferralProgramCreditRestoration r WHERE r.TenantId=s.TenantId AND r.InvoiceID=s.InvoiceID)
 GROUP BY s.TenantId,s.ClientID
 ) movements GROUP BY TenantId,ClientID
 HAVING SUM(Spent)>SUM(Earned)
 ) overdrawn) OverdrawnCreditOwners,
 (SELECT COUNT_BIG(*) FROM dbo.ReferralProgramAllocation a WHERE a.RewardUnit=N'COINS' AND
 (SELECT COUNT_BIG(*) FROM dbo.TblLoyaltyPointLedger p
 JOIN dbo.TblClientLoyalty w ON w.ClientLoyaltyID=p.ClientLoyaltyID AND w.ClientID=p.ClientID
 JOIN dbo.TblClient c ON c.ClientID=w.ClientID AND c.TenantId=a.TenantId
 WHERE p.IdempotencyKey=N'REFERRAL-ALLOC-'+LOWER(CONVERT(NVARCHAR(36),a.TenantId))+N'-'+CONVERT(NVARCHAR(20),a.ClaimID)
 AND p.ClientID=a.ReferrerClientID AND p.MovementType=N'REFERRAL_BONUS' AND ((p.SourceInvID=a.InvoiceID AND p.SourceInvType=N'مبيعات')
 OR (p.SourceInvID IS NULL AND p.SourceInvType IS NULL AND EXISTS(SELECT 1 FROM dbo.TblReferralVisitClaim rc
  WHERE rc.TenantId=a.TenantId AND rc.ClaimID=a.ClaimID AND rc.Status=N'REVERSED')))
 AND p.PointsDelta=a.AwardUnits AND p.PointsAfter-p.PointsBefore=p.PointsDelta)<>CASE WHEN a.AwardUnits=0 THEN 0 ELSE 1 END) InvalidCoinEvidence,
 (SELECT COUNT_BIG(*) FROM dbo.ReferralProgramCreditSpend s WHERE NOT EXISTS(SELECT 1 FROM dbo.ReferralProgramCreditRestoration r WHERE r.TenantId=s.TenantId AND r.InvoiceID=s.InvoiceID)
 AND NOT EXISTS(SELECT 1 FROM dbo.TblinvServHead h JOIN dbo.Location l ON l.LegacyBranchId=h.BranchID AND l.TenantId=s.TenantId
 WHERE h.invID=s.InvoiceID AND h.invType=N'مبيعات' AND h.ClientID=s.ClientID AND h.DisVal*100=s.AmountMinor
 AND h.GrandTotal>0 AND h.Payment>=h.GrandTotal AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
 AND (SELECT COALESCE(SUM(p.PayValue),0) FROM dbo.TblinvServPayment p WHERE p.invID=h.invID AND p.invType=h.invType)=h.GrandTotal)) InvalidCreditSpend;
 `);
 const row=result.recordset[0],names=['InvalidDynamicSource','InvalidDynamicVoucher','InvalidCoinEvidence','InvalidCreditSpend','UnexpectedCoinPosting','OverdrawnCreditOwners'] as const;
 if(result.recordset.length!==1||names.some(k=>row[k]==null||!Number.isSafeInteger(Number(row[k]))||Number(row[k])<0))throw Error('INVALID_DYNAMIC_AUDIT_RESULT');
 return Object.fromEntries(names.map(k=>[k,Number(row[k])]));
}
