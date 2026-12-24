# Product targets: transaction/migration plan (no DDL applied)

## Exact writer integration points

- `/api/sales` reserves existing SaleRequest idempotency then dispatches
  to `createSale` (extracted) or `createSaleLegacyFromRoute`. Both use
  SERIALIZABLE SQL transactions. Attach the same domain port after final
  invoice header/lines and stock write, **before** the request is marked
  committed or transaction commits. Do not add an asynchronous ledger
  after-write. Include explicit seller in canonical request hash so a changed
  seller on retry is a collision, not a replay. Keep feature off until both
  paths call the same port and readers can identify distinct postings.
- `/api/sales/[id]` uses the existing edit/delete owner gates; legacy
  repository replacement and reversal need one version-aware shared port
  before each commit. Persist preexisting identity, reverse old target and
  recompute new confirmed net. Same logic must cover extracted edit/delete,
  refund/cancel/void and any admin hard-delete or invoice branch transfer.
  Block only mutations of **new linked** invoices when a path cannot uphold
  the contract. Keep old, mixed and unknown untouched.
- #775 proposes typed catalog and invoice row snapshot. Reuse that exact
  typed product proof after its integration; never classify by item price or
  notes. UI seller choice must be explicit and validated against signed active
  branch + tenant employee assignment on server; audit cashier login remains
  independent. No public seller field in runtime until the atomic writer is
  ready, to avoid giving the user false confirmation.

## Proposed additive tables and constraints (draft, not executable migration)

1. Immutable product sale revision header: tenant, branch, invoice type and ID,
   revision, seller employee, signed business day and payroll month, confirmed
   final net cents, sale operation/replay reference, state/reversal linkage.
   Unique tenant/branch/type/id/revision; exact stable request key unique in
   applicable signed scope. Use `Location(TenantId,LegacyBranchId)` where
   verified in disposable catalog. Validate same-tenant active employee in
   transaction. Confirm invoice key availability before proposing composite FK;
   never add FK to invoice ID alone. Allocation child rows hold exact line ID,
   catalog product ID, quantity/allocated net/cost snapshot metadata, prevent
   duplicate line per revision, never coerce missing cost to zero.
2. Immutable target event with unique revision+kind and exact resulting employee
   ledger entry ref. Credit `product_target` (dedicated reason/type); reversal
   gets its distinct debit reason and immutable original event FK, not a
   deletion/overwrite of archived credit. Inspect actual SQL reason CHECK and
   all reporting surfaces, especially #780 dues, before additive CHECK update.
   Existing targets/commission stay untouched. Actual employee balance and
   payout cap include product target credit/debit; ordinary salary/target and
   partner profit exclude it. No duplicate debit on withdrawal.
3. Immutable allocation between a single existing ordinary payout debit and
   active target credit, exact same tenant/branch/employee, payroll month of
   credit, with replay key and unique link/event identity. Transactionally lock
   both sides and enforce cumulative paid <= payout/debit and allocated <= credit.
   Existing overpayment due to later sale reversal remains visible for review;
   do not borrow another employee's due. No heuristic allocation.

## Read-model path

Use existing Products page route, signed scope and its period filters, parsed as
branch/month. Read immutable active revisions and validated allocation joins
plus sale-date cost references. Report net sales, quantity by product and top
seller, targeted earned/paid/outstanding, and return margin as unavailable when
any COGS proof absent. Current cost from a master catalog is never evidence of
purchase cost on an older sale. Stock decrement currently validates quantities,
not independently verified sale-time historical cost in checked source. Ledger
API can expose a separate product-target field; do not silently add this to
general target or partner wages. Coordinate #780 before changing dues shape.

## Disposable acceptance (no historical or shared writes)

Clone schema-only after #775 + #780 baselines are resolved. Assert true SQL
keys, status/entry reason constraints, current column compatibility before any
DDL proposal. Synthetic tests must call both `/api/sales` writer variants and
the real edit/void/retry paths. Cover seller identity vs operator, missing/
foreign seller, exact type, split tender (one credit), discount rounding, stale
shift and tenant, multiple concurrent replay attempts, request-ID reuse changed
seller, injected fault after accrual before commit, duplicate/reversal,
reallocation and refund. Compare invoice/stock/treasury/payable totals before/
after. Verify typed credit/target never enters controlled/uncontrolled partner
income/expense/overrides. Test mixed/unknown unchanged, partial cost unavailable,
ordinary withdrawal one debit, proof-only payout and over-allocation display.
Historical target payouts totaling 250 are excluded from activation and fixtures.
