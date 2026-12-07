# Booking marketing attribution v1 — draft contract (#529)

Optional request field: `marketingAttribution` (not yet wired into the public create route). The canonical shape is:

```json
{"marketingAttribution":{"version":1,"firstTouch":{"source":"google","medium":"organic","campaign":"gbp_gleem","content":"booking_button","landingPath":"/branches/gleem","capturedAt":1796615999000},"lastTouch":{"source":"google","medium":"organic","campaign":"gbp_gleem","content":"booking_button","landingPath":"/branches/gleem","capturedAt":1796615999000}}}
```

Timestamps are integer UTC epoch milliseconds, checked against server time: 30-day window and at most 5 minutes ahead. First touch must not be later than last touch. Preserve first touch and last non-direct touch within the window. Allowed public pathnames only, no raw URLs/query strings, private routes, search terms, customer identifiers, arbitrary free text or tokens. Campaign/content are short controlled campaign slugs; the producer must not put personal data into them, as syntax checks cannot guarantee anonymity. Unknown fields stripped. Malformed/expired metadata normalizes to null. Direct is source=direct/medium=none; it must not overwrite tagged attribution. Unattributed is distinct from direct. Source/medium vocabularies are allowlisted; extend deliberately before launching new channels. The example time is illustrative.

This is a proposed contract, not a live API capability. No persistence, API wiring, analytics scripts, schema migration or production change in this initial commit.

## Integration requirements

- Explicitly parse optional field for public online creates only; internal/admin source semantics and authorization remain unchanged.
- Both route branches already converge on createPublicBooking; do not fork storage. Use authoritative tenant and committed booking ID. Freeze metadata for a logical request; idempotent replay must not update the original attribution or double count. Determine how optional metadata affects fingerprint compatibility; it must never break booking correctness.
- Inspect central immutable migration registry and actual staging Bookings/tenant key shape before authoring additive storage. Keep migration optional/backward compatible and apply only through guarded staging. Decide safe failure behavior before enabling persistence; do not silently report an unrecorded attribution as recorded or allow an analytics outage to break booking.
- Test malformed input, replay, rollback, concurrency, legacy and scheduling-port paths, tenant isolation and absence of personal data in payload/logs.
- Coordinate #457 reporting with real confirmed booking counts; no fake zeros/SEO inference. No GA4 until consent and measurement configuration are approved.
- Require exact-head independent review, CI and guarded staging evidence. No production database access, migration or merge.
