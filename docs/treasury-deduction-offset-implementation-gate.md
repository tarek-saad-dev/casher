# Forward deduction link: draft rollout gate

This patch proposes an idempotent additive SQL file outside automatic deployment.
**Do not apply the migration or enable capture until separate schema/release approval.**
No backfill. With the capture flag off, core transactions keep the existing path.
If enabled, a missing table or an unproven cash pair/ledger causes the entire
cash and employee transaction to roll back; do not retry silently in legacy mode.

The pair row validates signed branch and tenant masters, exact amount, cash
directions, active linked employee advance, and reversal liveness. A global
unique leg index forbids reusing even the opposite role. Pair/leg rows are
immutable. Restrict database permissions so only the approved application
writer may insert the link, and only the link trigger may insert leg rows.
The existing shared single-movement guard checks all protected edit/delete/reverse
paths that use it before touching either linked leg; confirm inventory coverage
before enabling capture. Hard delete is additionally blocked by cash FKs.

The classified-profit reader is independently default-off
(`TREASURY_DEDUCTION_OFFSET_CLASSIFICATION_ENABLED`). It never names the proposed
tables with the flag off. With it enabled, it only reclassifies exact linked
incoming offsets, never filters them out of gross cash. Do not enable either
flag before schema, guarded write inventory, command replay, and the isolated
acceptance below are approved. If reads are enabled they must remain enabled
for already-linked data even if capture is paused.
Physical payment balances, gross cash-in/out, payable and controlled overrides
must remain invariant. No old record can enter authorized forward-only capture.
No automatic historical classification, including the seven December candidates.

## Isolated test plan

Use a disposable cloned schema or a dedicated isolated SQL instance only, never
the shared staging database. Validate FK/deployment preflight, absence of
partial-install exposure, invariant after same submission/retry and concurrency,
reused legs (including opposite role), wrong tenant/branch/day/method/amount and
voided or missing ledger, transaction rollback after linking, one-leg edits
blocked with 409, exact cash/net/payable parity and no effects on ordinary income
or old rows. Rollback disables capture; don't drop populated link audit tables.

### Implemented replay draft; mutation inventory still required

The pair membership uniqueness protects cash references, not the business
command from producing two distinct pairs after HTTP retries. The draft UI retains a UUID per unchanged in-page submission until success, and
the server locks the tenant-scoped request key in the existing SERIALIZABLE
transaction before allocating any movement or writing a ledger debit. Its
structured fingerprint includes scope, employee, amount in cents, method and
notes. An exact replay returns committed document IDs; conflicting reuse returns
409. Flag-off callers still need no replay key. Page-loss/browser restart is
not a safe automatic retry: reconcile the existing deductions before submitting
again if the result was unknown. Capture remains off pending concurrent SQL tests. Check all legacy cash amount/category/method/branch
mutation paths, including hard delete and low-level reversals. A future paired
correction must be audited, atomically reverse both legs and the employee debit,
and record an immutable replacement rather than modify this link.

### Disposable SQL Server protocol

1. Obtain an isolated SQL Server database cloned from a **schema-only** export
   of the tested version with ephemeral credentials, not a shared staging
   environment or production data; apply baseline migrations there before
   loading synthetic fixtures. Verify distinct host/database, then apply the
   proposed SQL file twice and compare tables, constraints and triggers.
2. Run with both flags off: compare deductions API JSON and cash/payable/report
   totals against baseline. Then enable capture in the disposable app only.
   Seed two tenants, branches, shifts, methods, mapped employees and one normal
   store receipt. Post one real deductions request with a controlled fault
   immediately before commit to prove that both rows, debit and link roll back.
3. Submit concurrent retries and changed payload for one test request key; prove
   exactly one creation and exact replay, a 409 for changes, and no extra
   CashMove/ledger rows. Test cross-tenant/branch, swapped/reused IDs, unequal
   amounts, wrong method, mismatched date/day/shift, and missing/voided ledger.
4. Check one-leg edit/delete/reverse across API paths returns 409. With the
   profit reader enabled, compare gross payments, actual cash net, closing
   snapshot and employee payable before/after. Verify only the typed incoming
   counterpart changes the classified profit, exact archived/legacy categories
   and manual overrides retain baseline behavior. Remove disposable database
   after recording counts/assertions only.

Known guard gap: the historical best-effort edit/delete matcher can identify a linked *second* movement even if the requested expense itself is unlinked. Protect the chosen candidate before any updates or deletes; do not enable capture while either path can mutate it.

The link now pins the exact active advance ledger row ID with an immutable unique FK; deletion is restricted and the classified reader rechecks that exact debit, amount, date, tenant and branch. Still block capture and classification until other ledger-update/void paths are guarded: currently a direct void can invalidate reporting proof even where the ledger FK exists.

### Additional mutation coverage

The legacy secondary cash edit and low-level hard-delete/ledger cleanup now hold the forward leg lock before changing a linked target. Admin advance void and historical advance sync also check the leg in their write transactions. **Still not rollout-ready:** these app hooks do not certify every direct SQL/maintenance path. Do not add enabled hot-table triggers without checking action-specific `OUTPUT` compatibility in disposable SQL Server. Capture and profit classification stay off until the remaining inventory and isolation tests pass.

The NEW link pins the canonical employee ledger debit reason `deduction`. The existing advance category mapping selects the expense category but does not change ledger semantics. A legacy `advance` debit never qualifies as the pin and is never converted by this proposal.

### Runtime prerequisite and rollback order

Enable the general financial classifier and the proven-only offset reader **before** enabling capture. An explicitly requested capture with either reader disabled rejects the request before DB work; it never writes a legacy substitute. Pause capture first before reader changes; keep both readers active for already-linked records while investigating. No historical classification is introduced. Raw drawer/incoming/outgoing, methods and close continue counting both cash legs; only the proven classified P&L reader treats the counterpart as non-revenue.

Exact replay uses the signed eligible current branch/day/shift and the in-page stable token, not cross-scope storage. Typed receipts return persisted original date/time on creation and replay; legacy responses stay compatible.
