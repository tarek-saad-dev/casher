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

Current patch deliberately does not enable consumption for P&L and does not
change any displayed or archived profit result. Before release, complete and
review the separate profit-only reader for exact linked incoming counterparts.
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
