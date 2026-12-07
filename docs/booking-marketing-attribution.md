# Booking marketing attribution v1 — draft contract (#529)

Optional request field: `marketingAttribution` (draft, gated off by default). The canonical shape is:

```json
{"marketingAttribution":{"version":1,"firstTouch":{"source":"google","medium":"organic","campaign":"gbp_gleem","content":"booking_button","landingPath":"/branches/gleem","capturedAt":1796615999000},"lastTouch":{"source":"google","medium":"organic","campaign":"gbp_gleem","content":"booking_button","landingPath":"/branches/gleem","capturedAt":1796615999000}}}
```

Timestamps are integer UTC epoch milliseconds, checked against server time: 30-day window and at most 5 minutes ahead. First touch must not be later than last touch. Preserve first touch and last non-direct touch within the window. Allowed public pathnames only, no raw URLs/query strings, private routes, search terms, customer identifiers, arbitrary free text or tokens. Campaign/content are short controlled campaign slugs; the producer must not put personal data into them, as syntax checks cannot guarantee anonymity. Unknown fields stripped. Malformed/expired metadata normalizes to null. Direct is source=direct/medium=none; it must not overwrite tagged attribution. Unattributed is distinct from direct. Source/medium vocabularies are allowlisted; extend deliberately before launching new channels. The example time is illustrative.

This is a draft API capability, disabled by default. Migration 030 and gated write-path wiring are included; no staging or production apply, reporting, analytics scripts or public enablement has been verified.

## Integration requirements

- Explicitly parse optional field for public online creates only; internal/admin source semantics and authorization remain unchanged.
- Both route branches already converge on createPublicBooking; do not fork storage. Use authoritative tenant and committed booking ID. Freeze metadata for a logical request; idempotent replay must not update the original attribution or double count. Determine how optional metadata affects fingerprint compatibility; it must never break booking correctness.
- Inspect central immutable migration registry and actual staging Bookings/tenant key shape before authoring additive storage. Keep migration optional/backward compatible and apply only through guarded staging. Decide safe failure behavior before enabling persistence; do not silently report an unrecorded attribution as recorded or allow an analytics outage to break booking.
- Test malformed input, replay, rollback, concurrency, legacy and scheduling-port paths, tenant isolation and absence of personal data in payload/logs.
- Coordinate #457 reporting with real confirmed booking counts; no fake zeros/SEO inference. No GA4 until consent and measurement configuration are approved.
- Require exact-head independent review, CI and guarded staging evidence. No production database access, migration or merge.

## Proposed storage and activation

One nullable NVARCHAR(1024) JSON column on the authoritative Bookings row. No additional table, service, duplicate ID, or write transaction; BookingID uniqueness and existing branch/customer tenant checks remain the authority. No historical backfill. The feature flag defaults off, and missing/incompatible schema or a failed metadata readiness query omits attribution before the transaction. Only valid public online input is eligible. The original INSERT remains unchanged when attribution is absent. Valid attribution is parameter-bound to the same INSERT, so an idempotent replay cannot overwrite the first committed booking. It is not added to the request fingerprint, response, event or logs. No automatic retry of a failed booking INSERT for analytics reasons; normal transactional rollback remains authoritative. A database failure on the actual INSERT can still fail the booking and must be tested; do not enable until this risk is accepted and staging is green.

Migration 030 requires exact-head guarded staging, verified schema and explicit migration approval before production apply. Flag activation is a separate decision. Reporting must filter authorized tenant/branch/date before reading JSON, never expose row-level attribution or infer revenue. Review existing SELECT * / exports for accidental disclosure before activation, reserve migration ID against other open branches, define server-side retention, and measure readiness-query latency before enabling. The 30-day input window is not a storage retention policy. No automated data deletion is authorized.

## Privacy hardening

The draft v1 campaign vocabulary is now closed: `gbp_gleem`, `gbp_camp_caesar`; content `booking_button`. Other optional labels are omitted, including slug-shaped personal names and unique tracking IDs. The controlled vocabulary must be extended deliberately in both repositories for new campaigns. The extracted insertBookingHead helper is shared by booking runtime and tests; it does not alter the existing booking transaction, fingerprint or replay semantics. Disposable SQL acceptance is not a full staging booking journey.

## Staging acceptance gate

The existing Salon Booking E2E workflow now admits the isolated #529 branch to a focused attribution-only mode. It checks CI, dedicated tunnel, actual database/login, exact registry identity/checksum of migration 030 and compatible schema before any onboarding or booking writes. If migration 030 is pending or conflicting, the run fails before business mutations. It does not apply migrations. After schema admission, the existing synthetic tenant harness checks a fresh generated tenant, wrong-tenant request rejection, injected failure after booking head insert, single successful retry, changed-metadata replay without overwrite, notification suppression and cleanup of generated idempotency rows. No unrelated cashier/staff lifecycle operations in this mode. This is a planned real staging test, not evidence until its exact-head run completes successfully. Migration application requires a separately verified staging plan; never apply all pending migrations just to run this test.

## Migration collision hold

Staging run 47907535997 connected to last132_agent as drvo_agent and stopped before onboarding at migration identity/checksum mismatch. Open PR #416 already reserves 030 for member moderation; integrated #515 actually contains 030 partners overrides, 031 invoice history, 032 member moderation, 033 referral drafts and 034 referral lifecycle. Do not apply attribution migration 030 or modify any historical ledger/checksum. The next staging run is explicitly PLAN_ONLY and emits bounded registry metadata; even a matching registry must not proceed to synthetic onboarding in this mode. Final ID requires reconciling actual registry, all pending release manifests and contiguous ordering; 035 is only a candidate, not allocated. Do not invent gaps in the manifest or apply unrelated migrations. No production access.

## Registry inventory confirmed — 7 December 2026

Read-only staging workflow 47910025892 succeeded. Actual last132_agent ledger contains IDs 1–38, including 30 partners-financial-overrides, 31 pos-sale-invoice-history, 32 cut-club-member-moderation, 33 referral-program-drafts, 34 referral-program-lifecycle, 35 referral-program-allocation, 36 referral-program-vouchers, 37 referral-program-credit and 38 referral-credit-restoration. No booking-marketing-attribution key was present. #464 exact head 91140a9 contains 31 and 33–38; #515 exact head 1ba3e8c contains 30–34. The 030 attribution candidate is withdrawn; its unchanged SQL is preserved in db/pending-drvo-migrations/039-booking-marketing-attribution/schema.sql, and its provisional definition is in scripts/drvo/pending-migrations. 039 is the next proposed ID, not a globally approved allocation. Main's registered manifest/test are restored byte-for-byte; no active migration is added and no gap exceptions are created. Pending definition must NOT be applied on business databases or merged before it is promoted into the canonical contiguous manifest after 030–038 have been reconciled and exact checksums verified. Read-only plan stays enabled; disposable test consumes the pending SQL. This supersedes previous draft statements that 030 was registered and all 030-specific acceptance wording. No migrations applied on staging or production.

## Staging admission hardening

The read-only diagnostic now reports `ATTRIBUTION_STAGING_ADMISSION` separately from successful plan execution. True booking E2E refuses to start unless the candidate is registered in the central manifest with its exact identity/checksum, all preceding identities are registered and applied, and every applied ledger row matches a known definition and accepted immutable checksum. No automatic schema apply; 039 remains pending. This avoids treating a green diagnostic, manually created column, or isolated matching ledger row as permission for business writes. Unit coverage uses synthetic registry inputs only.

## Isolated combined registration (supersedes pending-path wording)

The #540 review-only candidate incorporates #575 exact manifest source through 038 and promotes the unchanged 039 SQL to the central manifest. No production or persistent staging migration execution authorized. The read-only staging workflow remains PLAN_ONLY and must show only the unapplied 039 blockers. Offline tests compare all 38 captured applied identities and exercise a synthetic 039 ledger row; disposable local SQL runs actual 039 schema/booking insert only. Neither proof is full staging E2E. Do not merge #540 before coordinated release of the underlying runtime migrations, confirmed independent review, explicit migration approval, and separate flag activation. The #575 manifest-only branch remains unmodified; no release or production schema changes are implied.

## Shared schema verification and privacy regression

Runtime and migration now use one read-only schema contract. Disposable local SQL executes the registered migration apply/verify functions and verifies that the real runtime readiness returns false before migration and true afterwards, rather than stubbing readiness. Added regression coverage for the existing public reader and staff booking list/detail projections and scheduling port forwarding/tenant request-key isolation. These cover named paths only; a complete export/log audit, agreed server retention, and authenticated staging E2E remain release gates. Proposed retention for approval: 90 days of row-level marketing metadata, then retain only approved aggregate counts; no purge or persistent job is implemented or authorized. No new database table, dependency or background service.
