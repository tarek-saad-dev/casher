# Catalog display release: conditional draft only

Do not merge or deploy this stack until booking-offer-events 058 (#914, exact reviewed registration fe5ca9277c9383e282f74eb92de21d12ca4f154f) is independently confirmed valid in production. That separate migration requires a backup under its existing policy. This draft neither authorizes nor creates a new backup, modifies the 058 migration, nor bypasses its controls. If existing authorized evidence cannot meet the 058 gate, stop and preserve the hold.

After 058 is separately applied, verified and landed, the proposed additive identities are 059 category-bilingual-names, 060 booking-recommendation-rank (depends on 059), and 061 booking-barber-display-names. Recheck final main, registry and immutable migration checksums before an official PLAN/APPLY; update candidate/test pins on any intervening change. No guessed numbering or production test data.

The category and employee changes preserve canonical IDs, existing labels and unrelated HR/financial fields. SQL bodies are unchanged from prior isolated reviews; only definition/path IDs are shifted. All three migrations retain their existing low-risk/no-backup policy. Existing owner instruction forbids new backups. CI exercises disposable SQL; green tests do not establish production readiness or applied schema.
