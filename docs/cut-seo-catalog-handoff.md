# CUT Salon — public catalog SEO handoff

Source: CUT developer brief dated 2026-12-07; issue #555.

## Website integration

Use the existing tenant-scoped `GET /api/services/catalog?type=serv&sort=protein` and the existing tenant/branch resolution parameters. Only opt in on the price presentation. No change to default sorting, response fields, prices, IDs, booking or POS behavior. The result reorders positively identified protein family/length variants inside existing category slots: Argan then Caviar then Organic; short then medium then long. Unknown, conflicting and non-protein labels are not guessed or moved. Services in distinct categories are not moved between categories.

Render the returned active service rows and prices; do not hardcode the brief's prices as transaction prices. Verify the real catalog contains the nine expected variants and their existing categories/IDs in staging before enabling the website integration. If a label is ambiguous or a family is in another category, resolve the actual catalog mapping with the owner rather than inventing records or changing accounting classifications.

## Acceptance

- Compare default versus opt-in response for both authorized branch contexts: IDs, category membership, prices, duration, active status, and metadata unchanged (generatedAt excepted).
- Verify actual named variants and order; absent/ambiguous variants remain unchanged and are a handoff blocker.
- Confirm the website uses the optional query only for price presentation.
- Verify targeted unit tests, exact-head CI and staging smoke. No production DB access or changes.

## Related work (not part of this PR)

- #529 / #540: optional booking marketing attribution. Existing operational Source must remain separate; pending migration identity reconciliation and production approval. Do not assume the contract is live or enable the feature.
- #457 / #458: aggregate Growth Intelligence report, extend that report after attribution is enabled.
- Existing booking config already exposes branch address, phone and default operating hours. Separate public profile metadata (Arabic/English addresses, weekly hours including overnight close, map and directions, public barber specialties) requires an approved tenant-scoped design; do not modify operational booking hours based on SEO text alone.
- The website owns 30-day UTM capture, redirect query preservation, GA4 confirmation event, page content, structured data and article publishing.
