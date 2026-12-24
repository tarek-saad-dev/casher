# Product target release readiness — no production apply from draft

The original seller credit remains immutable. Product-only new sales earn **20% of final net**; discounts are included, mixed/service invoices have no product target. The existing cash withdrawal posts one debit and an exact allocation; the product claim may roll across months without a new earned credit or cash receipt. Same-money correction keeps the original financial credit and versions composition/cost evidence; full verified refund/void reverses the target once. Unsupported partial/mixed-method refund, cross-branch move of an active product claim, untracked product reclassification, old closed period, or unproved cost is explicitly blocked/review only.

## Order (after separately authorized deployment)
1. Back up DB and confirm recovery; apply the reviewed invoice-correction event and replacement schema, then run `db/migrations/check-invoice-correction-readiness.sql`. Do not deploy ordinary correction writers before their required schema.
2. Apply additive `docs/product-target-draft/apply-product-target-earning.sql`, then `db/migrations/proposed-product-target-ledger.sql`, `db/migrations/proposed-product-target-correction-link.sql`, and `db/migrations/proposed-product-target-claim-rollover.sql` in that order. No backfill or destructive migration. Fail immediately on existing divergent draft schema; review rather than guessing.
3. Run `db/migrations/check-product-target-readiness.sql` against isolated staging, then signed acceptance for both checkout writers, both branches, sale/replay, full refund/recollection, paid allocation, rollover and reverse, report/privacy, and opening resource. These files are manual reviewed migration candidates; do not invoke production migration runner without distinct owner approval.
4. Final activation commit requires explicit approval and exact-head checks. Keep `PRODUCT_TARGET_CAPTURE_AVAILABLE=false` in `src/lib/sales/productTargetReleasePolicy.ts` until the entire lifecycle and all schemas are proven. The user-approved one-batch deployment must coordinate the existing signed POS idempotency, employee ledger dual write, product ledger, payout allocation, claim rollover, dashboard/claim read, employee product reader and partner exclusion flags; never enable a capture-only or credit-only subset.
5. After activation, pause capture if necessary, but do not disable product accounting readers or partner exclusion for already-booked history. Leave immutable correction/reversal paths available. Roll back using the reviewed code/feature policy, not deleting history or reverting additive schema.

## Historical December documents
`#511550` (100 EGP) and `#511551` (150 EGP) are owner-confirmed product target payouts. Existing notes only suggest the beneficiary; invoice links are not established. `HISTORICAL_PRODUCT_PAYOUT_PREVIEW_ENABLED` runs read-only manager+HR preview for exactly these documents and possible typed candidate invoices, never an apply. Do not turn amount matching or names into payout allocations or create a second treasury movement. Require exact signed preview/fingerprint and separate reviewed historical correction approval. Other historical correction gates remain disabled. No production records touched from this branch.

## Release flags (all default off in this draft)
- `POS_SALE_IDEMPOTENCY_ENABLED` and matching `NEXT_PUBLIC_POS_SALE_IDEMPOTENCY_ENABLED` (existing)
- Existing employee ledger dual write policy
- `PRODUCT_TARGET_LEDGER_ENABLED`, `PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED`, `PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED`
- `CASHER_PRODUCT_TARGET_LEDGER_READ=1`, `PRODUCT_TARGET_DASHBOARD_READ_ENABLED`, `PRODUCT_TARGET_DASHBOARD_ALLOCATIONS_ENABLED`, `PRODUCT_TARGET_CLAIM_DASHBOARD_READ_ENABLED`
- `PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED` (retain verified read/exclusion on capture pause)
- `HISTORICAL_PRODUCT_PAYOUT_PREVIEW_ENABLED` is read-only and separate
