# Public branch and barber profiles — contract (issue #557)

This slice is validation and public projection only, not a live CMS, API, database migration or publication. No new service/dependency.

## Existing source of truth
- Branch admin uses /api/admin/branches and BranchRecord/serializeBranch. Reuse existing address (Arabic), phone, identity and time zone. Default opening/closing times and actual employee schedules are operational and must never be modified by marketing display hours.
- /api/public/booking/config and /api/public/branches have existing tenant and branch visibility checks; do not widen them. Non-bookable public locations require an independently authorized publication policy.
- Employee legacy admin redirects to /admin/hr?tab=employees. Public booking barber mapper currently returns shortBio/bio null. Add approved localized descriptions only after storage and permission integration; do not replace job, booking eligibility or service assignments.
- Service specialties must reference existing tenant-owned, currently approved eligible service IDs, not inferred skills. Do not publish private employee phone, pay, identifiers beyond existing API contract, or other HR metadata.

## Candidate input and projection
Use profileContract.ts. Server resolves tenant + branch + employee from authenticated ownership, never body. Edit payload contains only profile fields; unknown keys rejected. Publication, revision and audit actor are separate server-controlled actions. Authorize using existing branch/employee edit ACL and tenant membership before validation. Use optimistic revision checks (409 on stale revision) and atomic audit on write, invalidate existing public caches on publish/unpublish. Public projection checks published revision and matching scope, filters stale specialties and never emits internal profile identity/revision. Null means missing/unpublished; null weekday within a complete supplied week means closed. Actual opening times remain independent.

Store nullable English address, landmarks AR/EN, public WhatsApp (E.164), complete seven-day display schedule (overnight close explicit), coordinates, localized bios, approved specialty IDs, revision/publish state and audit. Derive directions exclusively from approved coordinates via HTTPS Google Maps directions URL; do not accept arbitrary redirect/embed URLs. Coordinates are structurally validated, not evidence of actual map-pin correctness.

## Reference fixtures, NOT live defaults
Owner brief 2026-12-07: Gleem Sat–Thu 11:30–02:00, Fri 11:30–01:00 next day; Camp Caesar daily 13:00–00:00 next day (narrative/schema says midnight; table notation inconsistent). Coordinates tested as validation fixtures, not verified or published; compare Google Business Profile before publishing. Do not seed names/skills based on reviews or assume parking/product safety facts. Do not copy hardcoded CUT defaults into other tenants.

## Next implementation gates
1. Reconcile immutable applied migration ledger and concurrent manifests (#529/#540, #464/#515). No reserved ID guessed; no change to migration manifest in this PR.
2. Add smallest tenant-scoped durable schema using existing master-data/ownership keys, centrally registered migration, audit and optimistic revision; prove staging SQL tenant isolation, no booking schedule/permission side effects and no production credential access.
3. Wire admin editors in existing branch and HR employee screens, authorized API, public projection and cache invalidation. Verify API rejects foreign IDs/unauthorized edits, stale revision, invalid coordinates/hours and hidden profiles; staging browser and API smoke.
4. Human review, exact-head staging, controlled migration PLAN/APPLY with explicit approval and verified rollback, human merge. No production deployment or migration from this slice.

Website #128/#129 may continue independently with verified existing data. Do not consume these draft types as an active endpoint.
