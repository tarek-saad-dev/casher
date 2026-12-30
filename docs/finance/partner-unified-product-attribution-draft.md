# Draft: unified employee balance and separate partner cost-center evidence

**Review only.** This change does not change a ledger or report output. No database migration, production write, flag, historic correction, or release. The primitive is intentionally not called in production. A release cannot mark partner profit verified while the required evidence is incomplete.

## Observed current code

The merged one-balance policy (#964) deliberately removes the purpose selection/ordinary capacity limits and includes `product_target` credits minus `product_target_reversal` debits in `LEDGER_BUCKET_SELECT.TargetCredits` in `src/lib/services/employeeLedgerService.ts`. That is appropriate for an employee's one balance. It was not accompanied by a new cost-center allocation rule.

`mapPartnersEmployeeRows()` in `partnersReportService.ts` uses the same `targetCredits` when building salary + target and advance excess. `applyEmployeePartnerOverride()` computes `paidSalaryAndAdvances = salaryAndTarget + advanceExcess`; that flows into operating profit. The product allocation evidence reader proves only existing typed cash allocations and typed product claim settlements, not product composition of an untyped receipt or generic carryover. `employeeMonthCarryoverService.ts` now lets the whole balance be carried; the two settlement legs contain amount/month, not ordinary/product slices.

Example in Egyptian pounds: salary/ordinary target 100, retail earning 20, generic withdrawal 120. Current combined gross 120 is counted in partner costs. Merely changing gross to 100 does not safely fix it: the existing excess calculation can now count the 20 as additional advance, leaving partner cost 120. A generic withdrawal may also exceed accrued dues, so **amount matching cannot prove financial purpose**. Even when the net new product earning is zero, an earlier claim or a reversal can make a prior/untyped movement ambiguous.

## Narrow read-only primitive

`inspectPartnerProductAttribution` accepts integer minor units, asserts combined target = ordinary + signed product earnings, measures the exact ordinary accrual, and withholds cost-center readiness if untyped withdrawals or settlement movement remain in an employee's possible product exposure. It deliberately returns no final P&L amount. It does not decide which claim a historical cash movement paid. `none-proven` requires affirmative proof of absence across the employee's relevant authorized history, branches and carryovers, not simply zero new earnings. Pre-December 2026 returns only a preservation marker: no recomputation of any historic amount.

Next iteration should add distinct named aggregates to the *existing* `getEmployeeLedgerSummary` tenant/employee/branch/payroll-month scoped query, including `IsVoided=0`:

```sql
COALESCE(SUM(CASE
  WHEN l.EntryDirection=N'credit'
   AND l.EntryReason IN (N'target',N'commission',N'bonus')
  THEN l.Amount ELSE 0 END),0) AS OrdinaryTargetCredits,
COALESCE(SUM(CASE
  WHEN l.EntryDirection=N'credit' AND l.EntryReason=N'product_target' THEN l.Amount
  WHEN l.EntryDirection=N'debit' AND l.EntryReason=N'product_target_reversal' THEN -l.Amount
  ELSE 0 END),0) AS ProductTargetNetCredits
```

Retain combined `TargetCredits` for employee balance, verify the sum of the two separate components, and propagate the new values through branch/summary aggregation. Verify product ledger/posting and invoice identity, reversals and allocations under existing read-only scoped proofs; do not mistake arbitrary ledger tags for independently verified posting identity. Aggregate cash and settlement source legs **only with immutable exact event links**; ordinary labels introduced by #964 are not themselves proof. Backdated/voided rows, duplicate links, unknown legacy data, prior-month and inter-branch transfers require explicit evidence. Scope by authorized signed tenant/branch and reporting period as in the existing report. Do not widen the API serialization.

## Required owner decision for future unified withdrawals

Keep one employee balance and no cashier purpose question. Allocation is an accounting subledger decision and receipt stores the per-cost-center slices automatically in the same transaction. For ordinary balance 100 and product claim 20, one withdrawal of 50 leaves the same employee balance 70 under both choices:

| Policy | Ordinary paid | Product paid | Ordinary outstanding | Product outstanding |
| --- | ---: | ---: | ---: | ---: |
| Ordinary-first | 50 | 0 | 50 | 20 |
| Product-first | 30 | 20 | 70 | 0 |

Recommendation: ordinary-first, with any remaining withdrawal exceeding ordinary accrual drawn from proven product claims FIFO and any excess beyond both treated as ordinary advance. Future payments and transfers persist immutable slices, include the branch and source month, and carry the exact slice on transfer/reversal. No duplicate cash movements or duplicate employee deductions. Product-only earnings and proved product withdrawals/costs remain excluded from the partner company report. Product dashboard tracks product payout evidence; it is not inferred from generic cash.

This is a proposal, not a rule already agreed by the owner. No retroactive application of either rule. For already-issued ambiguous receipts/carryovers use independently provable exact evidence or an approved, documented accounting treatment; do not silently reconstruct payment purpose. No change to November and earlier numbers whatsoever. The December/current report must distinguish exact ordinary accrual from unavailable cost attribution; withhold a falsely exact P&L if a required cost component is unknown. Decide the report review UX before wiring the primitive.

## #850 accounting integration

At review of latest main d83f576e on 2026-12-30, the prior #850 candidate 8f912bde has 94 intended paths against the older 4cb76a70 base; main gained 27 commits/153 paths. The three overlapping paths:

1. `src/apps/pos/internal/legacySaleCreateAdapter.ts`: retain newer commerce pickup, CUT PASS issuance/redemption transaction and zero-collection behavior, and add the draft target invoice header BranchID inside the same transaction.
2. `src/lib/sales/legacyRouteSaleCreate.ts`: retain newer commerce pickup transaction and draft target invoice header BranchID.
3. `src/lib/services/employeeLedgerInterBranchSettlementService.ts`: retain the newer owner's no-purpose refusal policy, not the removed `assertNoUntypedProductObligation` guard. Preserve the draft role-distinct linked four-leg identity checks, exact scope and reversal/replay integrity; add approved cost-center slice proof where needed. Do not add new expense or settlement writes for tests to real data.

Preserve #967 migration 067 and exact scoped historical correction; #968 historical presentation; and every unrelated newer main file. Verify merge-base and changed-path overlap again immediately before refresh. Do **not** use an old green check as proof of this combined candidate. Update synthetic fixtures that currently expect separate ordinary/product withdrawals and carryovers to test the new one-balance rule, once its cost-center semantics are approved; they must assert one actual cash move, ledger conservation, no product inclusion in partner company costs, and exact month rollover/reversal. Run all seven exact candidate workflows including signed monthly acceptance (31 days x 2 branches), disposables, actual SQL, security/UI/build. Reconcile actual production clearing/payment setup and authorized branch/cash/employee/month balances with read-only evidence before proposing any release. No backups, production writes, schema apply, or flags in this draft.
