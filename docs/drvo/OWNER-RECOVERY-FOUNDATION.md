# Owner recovery security foundation — #566

Status: **design + executable policy and source inventory; no runtime activation**.
Baseline: main 806a63bc34e40bdea7c39110b8ae6cec057b930e. Parent #333 / #60.

## Observed boundaries

| Source | Current behavior / implication |
| --- | --- |
| src/lib/session.ts | HMAC-signed 24-hour staff cookie; signature, expiry, branch/tenant claims; no account revocation lookup. |
| src/app/api/auth/login/route.ts | Verifies legacy or scrypt credential and may upgrade legacy hash. Issue epoch must be captured from the credential that actually authenticated, not a later unrelated read. |
| src/app/api/public/signup/complete/route.ts | Creates initial owner cookie; separate issuance path. |
| src/lib/branch/switchBranch.ts | Verifies existing cookie, resolves branch/tenant, then calls createSession with a fresh issued-at time. Must preserve the authorized credential epoch, not elevate a stale cookie during renewal. |
| src/lib/api-auth.ts, src/app/api/auth/session/route.ts, GlobalAccessGuard.tsx | Different server consumers; revocation must apply centrally, including direct callers. |
| src/proxy.ts | Cookie presence only, explicitly defense in depth. Never treat it as authorization. |
| src/lib/employee-portal/credentialBinding.ts | Separate employee portal credential binding; do not confuse with staff/owner identity. |
| db/migrations/add-drvo-003-platform-core.sql | Membership ties tenant and legacy user, not a verified owner role or recovery contact. |
| src/platform/onboarding/provisionTenant.ts | Onboarding assigns admin role and creates membership; admin role alone cannot establish ownership. |
| src/platform/publicSignup/service.ts and otp.ts | Signup phone/email may be captured while OTP is optional; SIGNUP tickets cannot establish recovery authorization. |

Run the source inventory with `npx tsx scripts/auth/auditStaffSessionBoundaries.ts`. It uses the existing TypeScript compiler and emits paths/symbols only, scanning static source imports, re-exports and literal cookie references. It is not a proof of complete runtime coverage; review dynamic/computed callers, external integrations and direct credential writes before wiring. No DB or network access is needed.

## Proposed account-scoped revocation

- Prefer a sparse, durable SQL record keyed by the global legacy UserID (not tenant ID, since TblUser.Password belongs to the account). A successful lookup of an active user with no epoch record is epoch zero. Query failure, ambiguity or inactive user denies; never synthesize zero from errors. Proposed SQL INT range 0..2147483647; reject overflow rather than wrap or recycle.
- Existing cookie HMAC, expiration and tenant membership checks remain required. Add an authenticated credential epoch claim and compare to current account epoch at the central server trust boundary; do not trust proxy presence or client claims. Use request-local memoization at most, no stale cross-request cache. Measure extra SQL queries and p95 auth latency before rollout; reuse active-user lookup where safe.
- Fresh credential login must bind the epoch read in the same authoritative snapshot as the credential; password verification may be asynchronous. If a concurrent reset wins, an old login attempt may not mint the new epoch. Legacy hash upgrade must remain compare-and-swap. Initial signup issuance needs equivalent proof.
- Renewing or switching branches must preserve authorized epoch and original authentication time; a concurrent reset after verification leaves any newly issued stale-epoch cookie unusable. Do not make a current epoch from a request authenticated with an older one.
- Legacy cookies without epoch accepted only for a fixed, server-configured transition window and current epoch zero; no extension on branch switch. The window cannot be toggled indefinitely. After the window expires, require explicit claim. Existing signature/expiry checks remain independent.
- Credential reset and epoch increment must commit atomically under account lock. All credential-writing paths (including administrative changes) must be inventoried and made compatible before public recovery. Never reset all users or rotate shared session secret merely for one owner.
- Proposed policy in src/lib/auth/staffSessionEpoch.ts is pure and not imported by runtime auth yet. Its tests cover exact epoch, account separation, unavailable state, bounded legacy handling, malformed inputs and renewal. This is a contract, not deployed revocation.

## Verified ownership and contact (next slice)

Do not infer a verified channel from historical signup contact or from an admin role. Need authoritative owner membership provenance and explicit verified-contact enrollment, re-authentication on change, audit, and unique active binding policy. Ambiguous, legacy or unverified accounts use official assisted recovery. A signup challenge or operator test ticket is never accepted as recovery. The provider must independently support a purpose-bound one-time recovery challenge; public responses must be non-enumerating. No recovery endpoints or flags in this slice.

## Release and rollback constraints

Any additive migration uses the existing DRVO manifest and dedicated PLAN/APPLY approval. No production SQL from agents. First prove two tenants, all issuance/renewal/verification and credential-write boundaries, concurrent reset/login and unrelated-session continuity in last132_agent. Keep owner reset disabled until independent review and runtime proof. Rolling back to a binary unaware of credential epochs after actual revocations would reaccept old cookies; require a revocation-aware rollback build or keep reset disabled. Do not claim production-ready rollback or GA readiness from pure tests. No backup, production data, secret, service or schema change is made by this slice.
