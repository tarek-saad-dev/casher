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

## Owner-approved policy (30 December, 07:42 Cairo)

Only one employee account and one visible expense (مصروف). A single real expense creates one cash outflow and one employee ledger debit. Internal priority:

1. Verified positive prior-month carryover and incoming settlement credits. Outgoing/debit legs are consumption, never availability; preserve original cost center across branch/month, including retail product shares.
2. Employee-owned funding/income.
3. Tips.
4. Proven product-target earnings.
5. Current-month base salary, ordinary target, commission and bonus, all one priority (oldest ledger credit ID, then slice ID). This is the separate protected capacity for a *future* proposed percentage rule; neither 50% nor 60% nor any other cap is enforced now.

Deplete each earlier tier fully before the next. The employee's total balance remains the sum of all credits less all debits. Existing permitted draws beyond balance remain employee debt; no second expense, no invented credit. The expense button has no purpose selector. Existing manual employee expense block and other day/shift/branch controls stay in force. Explicitly verified salary/ordinary-work deductions (including typed attendance penalties with correct branch/month) consume tier 5 only, and do not consume product, carryover, funding or tips. Their actual ledger entries are not posted twice; only source consumption evidence is appended. Unclassified/generic historical deductions remain unknown. Never allocate an unexplained credit shortfall to an arbitrary named bucket.

If a positive incoming legacy settlement is proved but its origin composition is not, it can be consumed in tier 1 as `unknown` cost center. If the net source residuals fail to reconcile to the actual signed ledger balance, the existing expense is still represented by an exact unverified covered amount and any uncovered debt, not a fabricated source allocation. Source consumption can only resume after evidence reconciliation; unknown elements must not be represented as product or partner cost. Before December 2026, preserve the existing report data and do not allocate or backfill. Earlier ambiguous December flows must likewise not be reconstructed by amount matching.

Example: verified prior carryover/settlement 5, employee funding 10, tips 5, product 20, salary+ordinary target 80 = balance 120. One expense 90 consumes 5 + 10 + 5 + 20 + 50, leaves 30 ordinary. It is still one 90 cash outflow and one 90 ledger debit. If expense is 150, consume 120 and explicitly record 30 uncovered employee debt. Both examples contain no salary cap.

### Implementation in this draft

- `unifiedEmployeeExpenseAllocation.ts` is a pure deterministic integer-minor-unit planner with scoped source slices, exact shared-credit totals, previous consumed amounts and direct-reversal limits, no duplicate slice use, explicit debt/uncertain cost center, ordinary payroll capacity, and canonical idempotency intent verification. The separate deduction planner consumes only proved tier-5 sources; an unclassified deduction cannot name a source.
- `unifiedEmployeeExpenseDraftTransaction.ts` is a draft transaction orchestration contract: authorize + lock, check immutable prior request, require live operational context for new expense only, inspect locked sources, post one canonical expense, confirm exact linked cash/ledger debit and final ledger balance, then append immutable evidence. The mocked port fixtures exercise replay and rollback on failure; they do not prove a real SQL adapter.
- `unified-employee-expense-evidence-draft.sql` proposes append-only event/source/line data, scoped unique identities and immutable triggers. **Design SQL only, unregistered**; migration 068 belongs to another task. No application until a reserved migration number, approved exact plan, real isolated SQL tests and production readiness evidence.
- `unifiedEmployeeExpenseDraftLockSql.ts` defines the transaction-scoped exact employee/source admission lock SQL (unconnected, no production calls).

### Real adapter and evidence work still required

1. Authorize the real signed actor exactly at employee/tenant/branch, then lock transaction request ID tenant-wide and all participating product branch scope locks (`ProductTargetLedger:<tenant>:<branch>`) before employee expense scope locks (`EmployeeExpenseAllocation:<tenant>:<branch>:<emp>:<month>`), with branch/month keys sorted globally for transfers. Review shared lock order in every product sale/refund, payroll, expense, repayment, settlement, carryover and reversal writer before activation. Do not introduce a conflicting lock order or a browser-controlled input scope. Keep existing `SERIALIZABLE`, row lock and employee-expense policy protections. Replay compares immutable exact command identity (store SHA-256 of canonical server intent, not a mutable balance and not regenerated allocation), verifies retained receipt/slices, returns original cash/ledger event, including its reversal status, without a new debit.
2. Project active ledger rows and exact source slice availability under the original transaction and `UPDLOCK,HOLDLOCK`, matching the existing payroll-month fallback and tenant/branch scope. Materialize source slices only from proved positive credits; direct source amount from ledger entry and explicit product posting/invoice proof. One credit may have multiple bounded provenance slices, with slice original sum exactly equal to the actual credit. Source original availability minus direct linked reversals and cumulative active consumption (draws, verified deductions, outgoing transfers/carryovers), plus proven restores only. A reversal after payout can create a source deficit; it must not mint reusable money. Cross-month carryovers and interbranch transfers move source slices, not duplicate them, using pair identity and immutable links. Legacy unknown attribution remains distinct.
3. Wire every canonical expense writer, including existing `createExpenseThroughTreasury` and any HR/mobile/legacy path only after proving a unique linked employee ledger debit. Preserve one cash move/one employee debit and exact replay protection. Typed previously allocated product payouts must remain history and count once; no duplicate old payout allocation. Exact reversals restore previous source slices only once; edit must use a compensating event and new expense, never mutate existing evidence. Do not lift any existing manual expense block. Ensure ordinary debt can be retained in unified ledger, and repayment history does not create new earned value.
4. Extend the ordinary-vs-retail ledger component reader in the prior section, preserve old reports exactly, and consume both old independently verified product allocation evidence and new immutable withdrawal slice evidence without double counting a physical expense. Partner P&L includes ordinary accrual, excludes retail earnings and retail-origin cash/carryover exactly. Employee funding and tips retain their agreed non-company classifications. Unknown attribution is unavailable/review, not zero, not a fabricated company or retail amount. No historical refund/repricing or approval auto-inference. Decide review UX and explicit correction evidence for ambiguous legacy December movements before publishing a verified partner total.
5. Actual disposable SQL fixture must exercise two employees, two tenants, two branches, competing requests and same-request replay, zero/negative source balances, invalid/debit source, source partial consumption and reversal, paired interbranch transfer and next-month carryover preserving original cost center, typed and unknown deductions, historical immutable reports, and one cash movement/debit per expense. Test financial reports under both controlled/live audiences and mobile/desktop, monetary conservation to piaster, and failure after every write leg. Verify new writer and read model together before candidate integration; no production mutation or change in flags/roles to test.

## #850 accounting integration

At review of latest main d83f576e on 2026-12-30, the prior #850 candidate 8f912bde has 94 intended paths against the older 4cb76a70 base; main gained 27 commits/153 paths. The three overlapping paths:

1. `src/apps/pos/internal/legacySaleCreateAdapter.ts`: retain newer commerce pickup, CUT PASS issuance/redemption transaction and zero-collection behavior, and add the draft target invoice header BranchID inside the same transaction.
2. `src/lib/sales/legacyRouteSaleCreate.ts`: retain newer commerce pickup transaction and draft target invoice header BranchID.
3. `src/lib/services/employeeLedgerInterBranchSettlementService.ts`: retain the newer owner's no-purpose refusal policy, not the removed `assertNoUntypedProductObligation` guard. Preserve the draft role-distinct linked four-leg identity checks, exact scope and reversal/replay integrity; add approved cost-center slice proof where needed. Do not add new expense or settlement writes for tests to real data.

Preserve #967 migration 067 and exact scoped historical correction; #968 historical presentation; and every unrelated newer main file. Verify merge-base and changed-path overlap again immediately before refresh. Do **not** use an old green check as proof of this combined candidate. Update synthetic fixtures that currently expect separate ordinary/product withdrawals and carryovers to test the new one-balance rule, using the approved five-tier policy, once the real immutable cost-center adapter is proven; they must assert one actual cash move, ledger conservation, no product inclusion in partner company costs, and exact month rollover/reversal. Run all seven exact candidate workflows including signed monthly acceptance (31 days x 2 branches), disposables, actual SQL, security/UI/build. Reconcile actual production clearing/payment setup and authorized branch/cash/employee/month balances with read-only evidence before proposing any release. No backups, production writes, schema apply, or flags in this draft.
