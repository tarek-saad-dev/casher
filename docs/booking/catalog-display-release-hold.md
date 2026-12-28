# Catalog display release: conditional draft only

Do not merge or deploy this stack until booking-offer-events 058 (#914, exact reviewed registration fe5ca9277c9383e282f74eb92de21d12ca4f154f) is independently confirmed valid in production. That separate migration requires a backup under its existing policy. This draft neither authorizes nor creates a new backup, modifies the 058 migration, nor bypasses its controls. If existing authorized evidence cannot meet the 058 gate, stop and preserve the hold.

After 058 is separately applied, verified and landed, the proposed additive identities are 059 category-bilingual-names, 060 booking-recommendation-rank (depends on 059), and 061 booking-barber-display-names. Recheck final main, registry and immutable migration checksums before an official PLAN/APPLY; update candidate/test pins on any intervening change. No guessed numbering or production test data.

The category and employee changes preserve canonical IDs, existing labels and unrelated HR/financial fields. SQL bodies are unchanged from prior isolated reviews; only definition/path IDs are shifted. All three migrations retain their existing low-risk/no-backup policy. Existing owner instruction forbids new backups. CI exercises disposable SQL; green tests do not establish production readiness or applied schema.

## Latest evidence

#914 has merged at main 34cfb7fa6a3a958a764ad54abd2673765fc4e841, and its exact official APPLY receipt for fe5ca927 shows pending=[]: https://github.com/tarek-saad-dev/casher/pull/914#issuecomment-8160423893. The separate backup receipt reported VERIFYONLY failure and is not represented here as verified. Do not create a new backup. Await successful official production deployment and verify current 058 registration before the next exact plan. This draft still refuses publication until independent review and approved official PLAN/APPLY of 059–061, each retaining requiresBackup:false.

Prior 058 post-apply deployment 52360116131/job161952612779 succeeded including Verify Production. Subsequent main be3eef84 changes seven unrelated OTP paths only; no catalog/barber files overlap. Repinning for exact CI / official PLAN.
