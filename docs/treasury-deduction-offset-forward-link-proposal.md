# Forward linkage for generated employee deduction offsets (proposal only)

The existing deductions endpoint posts an outgoing expense under the employee's
mapped advance category and an equal incoming amount under «معادلة», within one
transaction. The employee ledger links only the outgoing leg. Old offsets contain
no durable peer ID. The legacy single-record edit/delete matcher is not proof:
its timestamp-or-amount match can select a different movement when more than
one candidate exists. The review endpoint makes no changes to accounting and
does not classify even a unique suggested candidate as an established pair.

## Proposed contract, requiring separate schema/release review

- Use a dedicated first-class relation (e.g. `TreasuryDeductionOffsetLink`), not
  payment transfer registry kinds or a note/tag. Required columns: owning tenant
  and branch, outgoing `CashMoveId` and incoming `CashMoveId`, and immutable
  creation metadata. Set unique keys on each leg, an inequality check on IDs,
  and schema-appropriate foreign keys. If one polymorphic registry is reused
  instead, introduce dedicated kinds and enforce the same unique role/leg
  invariants; no changes to the payment-transfer keyspace.
- Only the authorized deductions command creates it; both legs, the applicable
  employee-ledger debit, and the link commit/roll back together. Verify exact
  tenant/branch/day/shift/payment method, out/in directions, live equal positive
  cents, outgoing employee advance mapping, and generated offset category.
  Keep ordinary advance repayment and manually entered category rows separate.
- Direct single-leg edits or deletion must reject a linked generated offset or
  use the typed pair mutation in the same transaction. A paired correction or
  reversal must keep linkage auditable and preserve combined cash net zero.
- New writes only for automatic classification. Do not backfill inference from
  amount, timestamps, notes or category. Any historical link requires explicit
  record-level reconciliation, review and separately approved audit.
- Profit view may treat only linked offsets as non-revenue; both legitimate
  cash-book entries, the employee ledger and shift balances remain unchanged.
  Unlinked historical rows remain under review and should not silently alter
  previously published reports.

## Acceptance for a future implementation

Read-only historical incidence checks before rollout; rollback-only synthetic
staging creation showing one pair, both cash/employee amounts, zero gross
arithmetic drift, exact profit exclusion, and zero residual. Include concurrent
double submission, wrong tenant/branch, unequal amount/different day/shift/method,
one-leg attempts, already reversed/non-live peer, real advance repayments and
unrelated shop income. Verify primary and reporting views agree.
