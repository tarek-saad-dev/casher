# Unified employee expense — pre-activation population readiness (review draft)

**No execution authorization.** This is a read-only screening query for an existing signed manager endpoint or independently reviewed least-privilege projection. It has not run on production. It does not create a backup, source row, migration, flag, claim, adjustment, or financial mutation. The draft's hard-OFF constant stays false. Do not use a metadata-only account to read business ledger data.

## Signed scope and aggregate-only screening

Bind `@tenantId uniqueidentifier`, `@actorUserId int`, `@signedActiveBranchId int`, `@branchId int`, `@payrollMonth char(7)`, `@asOfUtc datetime2` through an authorized server-side manager session. Require the signed session, HR/report page authorization, matching tenant/member, active branch and report permission before the query. Branch 1 is only eligible when it is the active signed branch; branch 3 cannot be read just because it shares a tenant or by reusing branch 1's session. Never accept raw user-supplied tenant, actor, branch or unrestricted ranges. One active branch and one payroll month per call; only the aggregate output may be shared. No employee IDs/names or individual amounts leave the server. No NOLOCK or synthetic fallback for unavailable evidence. Use an existing read-only SNAPSHOT transaction if enabled (do not enable it live for this review); otherwise a single bounded coherent aggregate statement under a reviewed consistent-read transaction. Do not mix per-account state gathered before and after a concurrent mutation; if coherence cannot be proved, return unavailable and retry later.

```sql
-- Parameterized, read-only. Requires pre-authorized signed manager scope.
IF @tenantId IS NULL OR @actorUserId IS NULL OR @actorUserId <= 0
   OR @branchId IS NULL OR @branchId <= 0 OR @signedActiveBranchId IS NULL OR @signedActiveBranchId <= 0
   OR @branchId <> @signedActiveBranchId OR @payrollMonth IS NULL OR @asOfUtc IS NULL
   OR DATALENGTH(@payrollMonth)<>7 OR @payrollMonth NOT LIKE '[0-9][0-9][0-9][0-9]-[0-1][0-9]'
   OR TRY_CONVERT(date,@payrollMonth+'-01') IS NULL OR @payrollMonth < '2026-12'
   THROW 51901,'Invalid signed readiness scope',1;
IF (SELECT COUNT_BIG(*) FROM dbo.Location WHERE LegacyBranchId=@branchId) <> 1
   OR NOT EXISTS(SELECT 1 FROM dbo.Location WHERE LegacyBranchId=@branchId AND TenantId=@tenantId)
   OR NOT EXISTS(SELECT 1 FROM dbo.TblBranch WHERE BranchID=@branchId AND IsActive=1)
   OR NOT EXISTS(SELECT 1 FROM dbo.TblUserBranchAccess
     WHERE UserID=@actorUserId AND BranchID=@branchId
       AND IsActive=1 AND CanViewReports=1
       AND ValidFrom<=@asOfUtc AND (ValidTo IS NULL OR ValidTo>@asOfUtc))
   THROW 51902,'Readiness scope not authorized',1;
DECLARE @start date=CONVERT(date,@payrollMonth+'-01');
DECLARE @end date=DATEADD(month,1,@start);
WITH scoped AS (
  SELECT l.EmpID,l.EntryDirection,l.EntryReason,l.RefType,l.RefID,
    CASE WHEN l.Amount IS NULL OR l.Amount<0
      OR TRY_CONVERT(decimal(38,0),l.Amount*100) IS NULL
      OR l.Amount*100<>TRY_CONVERT(decimal(38,0),l.Amount*100)
      OR l.EntryDirection NOT IN(N'credit',N'debit') OR l.EntryDirection IS NULL
      THEN 1 ELSE 0 END AS Invalid,
    TRY_CONVERT(decimal(38,0),l.Amount*100) AS Minor
  FROM dbo.TblEmpLedgerEntry l
  JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenantId
  WHERE l.BranchID=@branchId AND l.IsVoided=0
    AND (l.PayrollMonth=@payrollMonth OR
      (l.PayrollMonth IS NULL AND l.EntryDate>=@start AND l.EntryDate<@end))
), accounts AS (
  SELECT EmpID,
    SUM(CASE WHEN Invalid=0 AND EntryDirection=N'credit' THEN Minor
      WHEN Invalid=0 AND EntryDirection=N'debit' THEN -Minor ELSE CONVERT(decimal(38,0),0) END) AS BalanceMinor,
    SUM(CONVERT(bigint,Invalid)) AS InvalidRows
  FROM scoped GROUP BY EmpID
), rowStats AS (
  SELECT COUNT_BIG(*) AS ActiveRows,
    SUM(CONVERT(bigint,Invalid)) AS InvalidRows,
    SUM(CASE WHEN Invalid=0 AND EntryDirection=N'credit' THEN Minor ELSE CONVERT(decimal(38,0),0) END) AS CreditMinor,
    SUM(CASE WHEN Invalid=0 AND EntryDirection=N'debit' THEN Minor ELSE CONVERT(decimal(38,0),0) END) AS DebitMinor,
    SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason=N'settlement' THEN 1 ELSE 0 END)) AS SettlementCreditRows,
    SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason=N'employee_funding' THEN 1 ELSE 0 END)) AS FundingCreditRows,
    SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason=N'tip' THEN 1 ELSE 0 END)) AS TipCreditRows,
    SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason=N'product_target' THEN 1 ELSE 0 END)) AS ProductCreditRows,
    SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason IN(N'monthly_salary',N'hourly_wage',N'target',N'commission',N'bonus') THEN 1 ELSE 0 END)) AS OrdinaryCreditRows,
    SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND (EntryReason IS NULL OR EntryReason NOT IN(N'settlement',N'employee_funding',N'tip',N'product_target',N'monthly_salary',N'hourly_wage',N'target',N'commission',N'bonus')) THEN 1 ELSE 0 END)) AS OtherCreditRows,
    SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'debit' AND EntryReason IN(N'advance',N'payout') THEN 1 ELSE 0 END)) AS ExpenseDebitRows,
    SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'debit' AND EntryReason IN(N'deduction',N'adjustment') THEN 1 ELSE 0 END)) AS UnclassifiedDeductionAdjustmentRows,
    SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'debit' AND EntryReason=N'product_target_reversal' THEN 1 ELSE 0 END)) AS ProductReversalRows
  FROM scoped
)
SELECT @branchId AS BranchID,@payrollMonth AS PayrollMonth,
  (SELECT COUNT_BIG(*) FROM accounts) AS AccountCount,
  (SELECT COUNT_BIG(*) FROM accounts WHERE InvalidRows=0 AND BalanceMinor>0) AS PositiveAccounts,
  (SELECT COUNT_BIG(*) FROM accounts WHERE InvalidRows=0 AND BalanceMinor=0) AS ZeroAccounts,
  (SELECT COUNT_BIG(*) FROM accounts WHERE InvalidRows=0 AND BalanceMinor<0) AS NegativeAccounts,
  (SELECT COUNT_BIG(*) FROM accounts WHERE InvalidRows>0) AS InvalidAccounts,
  (SELECT COALESCE(SUM(BalanceMinor),0) FROM accounts WHERE InvalidRows=0 AND BalanceMinor>0) AS PositiveBalanceMinor,
  (SELECT COALESCE(SUM(-BalanceMinor),0) FROM accounts WHERE InvalidRows=0 AND BalanceMinor<0) AS DebtBalanceMinor,
  r.*,
  CASE WHEN OBJECT_ID(N'dbo.EmployeeExpenseAllocationEvent',N'U') IS NOT NULL
        AND OBJECT_ID(N'dbo.EmployeeExpenseAllocationSource',N'U') IS NOT NULL
        AND OBJECT_ID(N'dbo.EmployeeExpenseAllocationLine',N'U') IS NOT NULL
       THEN 1 ELSE 0 END AS EvidenceTablesPresent
FROM rowStats r;
```

Typed reason counts are **screening**, not proof of source or paid retail commission. Empty rows may yield NULL sums; convert NULL to zero only after a successful exact scoped query with `ActiveRows=0`, never on denied/unavailable/error. Schema-present is not checksum or migration proof. Totals are integer minor units. This query performs no retroactive allocation and returns no individual records.

## Schema rollout and activation gates

1. Current head must pass exact hosted SQL, build, signed full-month and independent review. Separately obtain reviewed production read-only schema contract and aggregate branch/month screening through the signed owner session (no raw branch override or metadata reader). Confirm actual production database and schema version; do not read secrets or unrelated business data.
2. Reserve the next nonconflicting migration ID with the release owner; 069 is already used. Register exact existing review-only DDL `docs/finance/unified-employee-expense-evidence-draft.sql` only after independent schema/lock/index/trigger review. It installs immutable event/source/line, payroll-deduction revision/line, ordinary-credit revision/line, attendance notice, and manual-target request tables. No backfill, no ledger/cash UPDATE/DELETE, no backup. Exact tenant/branch/month keys, source lineage, immutable receipt/replay and explicit lock contract must be retained. Preflight metadata in a read-only operator; apply only through approved official separately scoped migration-control.
3. Publish default OFF only if independently approved. Existing accounts remain unchanged. An empty source table after migration does **not** prove existing credits are attributable. Do not start assigning historical rows or mutating old periods. A clean zero/new account may become attributable once its first actual new canonical credit is captured, but only after a reviewed tenant/branch activation boundary; current hardcoded flag alone is not a safe global live enablement.
4. Before any pilot activation, construct a signed aggregate-only readiness projection from actual immutable evidence and linked exact current rows, applying the same source validation, corrections, retail claim bridge, linked transfer/settlement, and exact arithmetic as the writer. A raw SUM of source rows is insufficient. Per account compare verified net available slices to max(0, active monthly ledger balance), check all product root/claim allocations and exact receipts, void/revision/transfer lineage, no duplicates and no unexplained adjustment deficit. Report only counts by states: exact reconciled, zero/debt/no capacity, legacy unknown, invalid or unavailable, retained historic claim/reconciliation required. No automatic source creation because a reason string looks plausible.
5. Runtime eligibility must be explicit and reviewed: scoped tenant/branch allowlist and per-account readiness, with recheck of scope and locks at actual canonical commit. Unreconciled legacy accounts keep existing dollar/piaster balances and one generic authorized expense per existing no-cap behavior, but new covered expense is marked reconciliation-required and known protected/retail slices are not falsely declared spent. An independently proven typed carryover can retain priority 1 while its cost center is unknown; that case remains visible for review, not a fake ordinary or product amount. An unknown residual can belong to an earlier tier or represent a prior debit, so verified sources cannot be strictly ordered through that gap unless the gap's identity, priority and remaining amount are independently proven. No user-visible purpose selector and no 50/60% cap now.
6. Product payout/partner reports must remain review rather than guessing when paid-source evidence is incomplete; pre-December values stay as-is. Reconcile actual authorized branch cash/ledger/report totals; keep current flag OFF until all exact evidence and controls are proven. Do not silently bypass a denied branch or modify prior months.

No live execution, schema application, flag activation, or backups are authorized by this document.
