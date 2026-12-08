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

## SQL adapter slice (pending registration and staging)

CI run 47928408365 verified the original 9 tests. Source audit discovered 65 staff-session boundary files, 57 with direct getSession imports, and three explicit issuance callers (login, signup, branch switch). Static inventory is not runtime coverage.

The proposed sparse schema is stored under docs/drvo/owner-recovery/staff-credential-epoch.proposal.sql, deliberately outside the migration manifest. Main ends at migration 029; pending #515 uses 030–034 and #464 uses 035–038, while other open PRs also allocate 030. Do not independently assign or renumber released/pending migrations. Reconcile with the migration owner before registering an immutable migration, then run approved staging/PLAN/APPLY.

src/lib/auth/staffEpochRepository.ts implements account-keyed read and compare-and-advance using a caller-owned transaction. It is deliberately not imported by active session code. SQL errors fail closed; epoch zero is returned only for a validated active account read. No positive result is accepted from a malformed SQL response. Account lock precedes epoch lock, expected epoch guards concurrent resets, overflow fails without wrap. The draft schema has no cascade or foreign key that would change legacy account deletion behavior; retained epoch rows prevent accidental reset-to-zero and ID reuse needs separate policy review. The future password update and challenge consumption must occur in the same transaction; the adapter alone provides no recovery authorization. Mock repository tests verify query bindings and result handling, not real SQL lock semantics. Actual SQL transaction/concurrency tests on last132_agent remain required.

Known password writer: src/app/api/users/[id]/route.ts PUT updates TblUser.Password with hashPassword; it must join the epoch transaction before activation. Login's opportunistic legacy rehash must not mint a newer epoch. Continue static credential-write inventory including scripts, triggers, stored procedures, external Windows/local database paths. No runtime behavior or production data modified.

## Disposable real SQL proof

Previous head e84f6859 CI 47930262256 passed all 15 targeted tests (6 policy, 6 repository, 3 inventory). New workflow Staff Epoch — Disposable SQL QA exercises the exact proposed schema and real repository queries against a fresh loopback SQL Server 2022 service container, with fabricated accounts and no staging/production secrets. It refuses existing fixture DB, proves login/db, checks autocommit denial, rollback of credential and epoch, concurrent expected-epoch updates, inactive/overflow behavior and old/new/unrelated-session decisions. No application runtime imports the adapter. The service is destroyed by the hosted runner; no persistent VPS storage. This is SQL-engine proof on minimal synthetic schema, not full actual staging schema or route-level integration. Staging and controlled migration registration remain pending.

## Signed-cookie bridge (pre-rollout)

Disposable SQL CI 47936371691 succeeded with all five PASS markers; CI 47936371629 also passed. The current slice adds an optional signed CredentialEpoch claim, validates it strictly, and checks the authoritative epoch on every central verification of an explicitly bound cookie. Unavailable SQL throws a transient error rather than treating it as a revoked token; server reads never mutate cookies. Bound branch renewal retains the exact previously verified epoch and original issue time, verifies against SQL again before minting, and limits cookie lifetime to the remaining authentication lifetime. Existing unbound issuance and reads remain unchanged, so there is **no new DB lookup for current production cookies**, and no active login/signup route issues a bound cookie yet. This is a compatibility bridge, not a revocation rollout: unbound cookies remain valid under existing policy until the separate reviewed migration/issuance/legacy cutoff is wired. Never allow actual credential reset until that work and password-writer coverage are complete. New boundary tests use mocked SQL; prior real SQL fixture tests are separate, not full authenticated staging. No production env or schema change.
## Strict staging-only issuance and password-writer bridge

The isolated SQL gate on d910c185 passed again (47942829693); CI was still running at authoring time. The new switch STAFF_EPOCH_STAGING_ONLY=1 is deliberately restricted to isolated QA; actual DB_NAME() and SUSER_SNAME() must match last132_agent/drvo_agent before new DB paths. Existing production behavior stays off. In strict mode reject all unbound cookies (no production legacy compatibility rollout yet); login captures password and epoch in one locked SQL statement before async password verification, passes that epoch to issuance (which rechecks it); new signup issues epoch zero only and cannot acquire a newer credential version. The known administrative password update uses the same SQL transaction for compare-and-advance and tenant-scoped profile/password update. No self-service reset endpoint or production switch. Remaining: route-level authenticated staging proof, actual migration sequence and reviewed compatibility cutoff, complete external/direct credential writer inventory and owner-contact provenance. Strict switch is not an authorization mechanism and must never be used on production; no configuration changed by this commit.

## Recorded owner provenance (strict isolated QA)

Head 73260cd passed CI 47943448386 and real SQL QA 47943448476 (including login credential snapshot). The new draft TenantRecoveryOwner table captures the exact account and membership created by trusted tenant provisioning in the same transaction, only when strict staging mode is requested. No historic inference from admin roles, signup fields, or existing memberships. Read requires active tenant/account, matching membership and no additional membership for that account; a recorded owner is not a verified recovery contact. One binding per tenant/account/membership, no cascade. Before registering the migration, coordinate ownership transfer, archival and synthetic fixture cleanup policy; the foreign key deliberately prevents deletion of bound membership without explicit lifecycle handling. Real SQL disposable fixture now covers provenance rollback, separate tenants, non-owner admin denial, duplicate owner rejection and ambiguous membership. No live contact verification, enrollment endpoint or reset enabled. Existing deployments and historical tenants are unaffected; assisted recovery policy remains required for legacy owners.