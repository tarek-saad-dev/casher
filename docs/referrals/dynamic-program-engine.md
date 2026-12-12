# Dynamic referral engine — incremental implementation

## Phase 1: pure program rules and simulation
The existing permanent 50/20 checkout remains unchanged and default-off. A
program version now has a typed contract with tenant, effective interval,
timezone, priority, referrer/invitee segments, branch and allowed service scope,
invitee audience, minimum invoice, friend discount basis points, and reward rule.
Rules use AND across configured dimensions and OR within segment lists. V1
selects one eligible program by descending priority then stable program ID;
overlapping matching versions of one program fail closed. No stacking is enabled.

The monthly cumulative reward 20/45/75 EGP is represented in integer piasters:
2000/4500/7500. The next award is 2000, 2500, 3000; a fourth referral gets
zero additional reward. Progress is scoped by tenant, owner, program/version,
and calendar month in the business timezone. A new month starts at zero.
Percent vouchers are per-referral only, not cumulative percent balances.
The 50/20 preset is represented as 5000/2000 basis points. This is not yet
wired to preview, checkout, or payment; it cannot issue or spend anything.

## Phase 2: admin visual sandbox
The existing referral center now includes a clearly marked simulation tab.
Operators can edit program windows, audience, scopes, rewards and tiers, and
supply synthetic sale facts. The same pure evaluator computes eligibility and
incremental rewards. All inputs are ephemeral, no requests or persistence are
made, and no button publishes a program. Scope identifiers are illustrative
until tenant-owned lookup APIs exist. UTC inputs and business-month timezone
are explicit. UI regression tests cover tier changes, eligibility, presets,
invalid rules and no HTTP calls.

## Phase 3: draft persistence (backend only)
Migration 033 adds one tenant-scoped append-only revision table; 030 and 032
remain reserved for integrated candidate #515. Admin-only GET/POST under
REFERRAL_PROGRAM_DRAFTS_ENABLED (default off) provide bounded listing and
optimistic versioned save. The server rejects caller-supplied tenant, actor,
published state, malformed rules and stale writes. Draft rules cannot be
selected by live checkout. Scope IDs are draft input only, not authoritative
eligibility. No publish endpoint or live UI binding yet; isolated SQL and API
acceptance must pass before any release. Existing migrations are immutable.

## Phase 4: explicit draft management UI
The builder now supports named draft creation, bounded list, opening saved rules,
and saving a new revision with the exact expected version. It does not fetch
until requested and never posts during simulation. Unsaved replacement requires
confirmation. Uncertain or conflicting saves block retry until the operator
reviews/reloads the saved draft. Scope selection remains synthetic/free text.
No publication or payment integration. Time inputs preserve sub-minute UTC values.

## Phase 5: owned catalog scope and disposable SQL acceptance
Draft save now checks selected branch and catalog item IDs against current tenant
ownership, active branch status and positive-price non-deleted items in the
same serializable write transaction. Explicit admin lookup uses bounded lists
of named options; this is draft scope only, not financial service eligibility.
The existing disposable SQL fixture applies 033 and exercises actual repository
create/list, stale-version races, immutable history, actor audit and foreign
scope/program denial. No new service or workflow. Publication remains disabled
until authoritative segment and transaction/reward integration are available.

## Phase 6: administrative lifecycle contract
Normalize SQL UUIDs to lowercase on both save and list to fix actual disposable
SQL acceptance mismatch. Add pure approval/pause/resume/end transitions and
UTC scheduling, optimistic revisions and immutable program version selection.
No financial authorization. Migration 034 records approval/pause/resume/end
as immutable events linked to the exact draft version; actor and optimistic
revision are recorded. Only newest drafts can be approved; ending is terminal.
The admin-only API requires both default-off flags and same-origin writes.
Scheduling is derived from the approved version's UTC window without a worker.
Branch/catalog scope is rechecked on approval/resume. No checkout consumer;
financiallyEnabled is always false. Real SQL tests added; exact 2c0bb1b disposable SQL passed.

## Phase 7: administrative lifecycle controls
The saved-draft builder exposes explicit status refresh, version-specific
approval, pause/resume/end with confirmation, and a permanent warning that
financial operation is off. Unsaved or uncertain drafts cannot be approved;
stale/uncertain lifecycle responses require refresh, no automatic retry.
UI and API tests added. No checkout consumer or reward accounting.

## Phase 8: configurable reward limits (simulation)
Optional immutable draft limits: program lifetime claims, referrer calendar-month
claims, program lifetime issued reward units, referrer monthly issued units.
Reward units are piasters, coins or voucher COUNT, not percentages or realized
voucher/discount expense. Usage is program-wide across versions, separated by
reward unit; no implicit refund subtraction. Null means unlimited; zero blocks
positive usage. Reject entire claim on exceeded cap, do not clip a tier or
fall through to a different program. Missing/inconsistent usage fails closed.
Existing draft JSON remains compatible; no migration. This is only evaluation
until authoritative locked usage and wallet integration exist. Builder edits and
saves the optional caps with each revision, clears reward caps on unit change,
and requires explicit synthetic aggregate usage before capped simulations.
No polling, financial writes or dependency changes.

## Phase 9: transaction allocation foundation
Migration 035 adds a single append-only allocation evidence table, linked to
paid claims, exact rule version and lifecycle revision, with unique claim and
invoice keys. It has no wallet/payment consumer and does not backfill existing
claims. The allocation service serializes on the same program draft lock as
administrative changes, reads aggregate usage and appends inside the caller's
transaction, rejects legacy voucher claims and duplicate cross-program use.
A replay of the same claim returns stored evidence; a mixed-version monthly
tier is rejected until the mid-month policy is implemented. The service is
 deliberately restricted to disposable SQL CI
until authoritative pricing, segment/visit facts, refund handling and wallet
integration are available. Usage is gross allocations rather than issued
reward balances. Existing 20% vouchers and 023 constraints remain unchanged.

## Phase 10: canonical configurable pricing
Introduce a basis-point pricing helper using the existing canonical POS totals
calculator and exclusive discount rules. Preserve the fixed legacy 50/20
wrappers. In the disposable allocation fixture, validate catalog prices and
recompute the invoice subtotal, header discount and paid total before recording
allocation evidence. The SQL scenario now uses a 30% friend discount and tests
wrong quantity and price rejection. Fixture lines are still supplied by the test,
not authoritative persisted line items; no live sale writer consumes the dynamic
helper and allocation cannot issue a spendable reward. No new schema.

## Phase 11: existing voucher ledger compatibility
Migration 036 extends the existing voucher table with a nullable claim link
and a composite allocation FK. Unlinked legacy vouchers must remain 20%;
linked vouchers can have a valid variable rate. No historical row rewrite.
The legacy wallet reads 20% only until a variable-rate public/POS contract
is ready. No separate voucher wallet, no EGP balance or points issuance.
Variable-rate issuance appends to the original voucher ledger in the same
allocation transaction, replay returns the original voucher ID. Fixture-only
redemption locks the paid invoice and voucher, checks stored rate and catalog
money math, and consumes that exact voucher. SQL acceptance covers 25% issuance,
wrong-rate rollback, single use and restoration via the existing refund helper.
No actual POS writer or public wallet exposes the dynamic path yet.
Migration changes an existing constraint and needs reviewed production plan
and recoverable backup; rollback must retain earned vouchers.

## Phase 12: CUT Coins fixture adapter
Post integer coin deltas to existing loyalty balance and REFERRAL_BONUS ledger
in the allocation transaction. Stable claim idempotency key, owned active wallet,
conditional balance update, no movement for zero delta. No new wallet or live
migration. Real production procedure, tier policy, all spend writers, refunds,
and authenticated checkout still require verification. EGP credit remains evidence.

## Phase 13: retire unsafe legacy point redemption
The historical static reward redemption route trusted caller clientId, read
balance outside its transaction, and deducted points without persisting a
fulfillable entitlement. It now uses the existing unconditional legacy route
quarantine for POST and OPTIONS, independent of wallet flags. The verified BFF
catalog remains read-only; no new debit path is exposed until atomic inventory,
wallet and POS fulfillment are proven. Other legacy read endpoints still have
conditional quarantine; review their exposure separately. The disposable coin
posting adapter is not evidence of production spend writer safety. No EGP promo
credit issuance or production activation.

## Phase 14: promotional EGP credit fixture
Use immutable CREDIT_MINOR allocations as the earning source; migration 037
adds only spend evidence (one per tenant/invoice) and owner indexes. No second
balance, cash payouts or payment-method accounting. The isolated adapter locks
the tenant customer, derives earned/spent/available in minor units, rejects
overspend, compares the fixed-discount canonical paid invoice, and handles
identical replay. No stacking with referral/voucher fixture paths. Earned
allocations remain gross across source refunds per existing honored-reward
policy; credit spend refund restoration is NOT implemented. No live POS/member
consumer or backfill. Production migration requires fresh reviewed plan and backup.

## Phase 15: full credit spend restoration fixture
Migration 038 adds one immutable restoration per original tenant/invoice spend,
with actor and timestamp. Amount is inherited from the original spend; no second
balance or duplicate award. Net spent excludes restored spends, gross earning
is unchanged. Owner lock and original-spend key prevent concurrent double refund;
restored invoice remains tombstoned and cannot replay as a successful spend.
Fixture validates paid invoice ownership and discount; rollback and repeat-refund
tests append to existing SQL scenario. Only the enclosing disposable FULL refund
transaction deletes synthetic invoice/payment rows. No actual POS audited delete,
stock/treasury, partial refund, expiry or source-award policy activation yet.
Prior 15a6bca exact-head CI/disposable SQL result was not available at inspection;
new exact-head acceptance must cover both phases before further integration.

## Phase 16: credit purchase lock-order correction
Exact ddb71cc disposable SQL run 47904953476 failed on the concurrent credit
spend scenario: SQL chose a deadlock victim instead of the expected insufficient
credit rejection. The prior fixture inserted invoice/payment rows before taking
the owner lock. The purchase adapter now takes owner/spend/aggregate locks,
checks balance and computes canonical pricing before invoking the supplied
same-transaction invoice writer; then verifies persisted payment and records
spend. A new purchase without the writer is rejected; replays never invoke it.
The original race assertions remain strict (one success and CREDIT_INSUFFICIENT),
with no deadlock suppression/retry. Restoration still uses the owner-first order.
This is isolated CI only, not proof of live POS writer lock compatibility.

## Phase 17: current customer segment definitions
Exact a07d28e disposable SQL and CI passed including credit spend/restoration.
Four stable segment keys plus configurable minimum settled invoice count and
lifetime paid spend (minor units). Builder exposes fixed choices and threshold
syntax; unknown draft keys are preserved but cannot be approved/resumed.
Isolated SQL adapter derives a CURRENT snapshot for an owned customer, excluding
unsettled/cancelled/foreign-branch invoices and optionally the current invoice;
checks single active loyalty wallet and active member link with current phone
match. Paid invoice count is not necessarily physical visit count. No historical
as-of, recency, spend window or reactivation support. SQL fixture proves boundary
and tenant checks and passes actual derived keys to the pure selector. No live
allocation/checkout consumer, no new migration or persisted segment cache.

## Phase 18: isolated approved-program selection
Exact 9542448 disposable SQL and CI passed. Read-only fixture selector resolves
permanent code owner, current settled first-visit facts, owned branch, canonical
catalog price, and bounded latest approved program versions. Draft revisions,
paused/ended and out-of-window versions are excluded. Priority descending then
stable ID selects one winner; shared allocation aggregate evaluator checks
budget and monthly deltas, with no fallback when the winner is blocked. It
returns immutable version/revision and canonical price with financiallyEnabled
false; never reserves a claim or issues a reward. Active non-NEW audience and
oversized program/segment sets fail closed. No live POS integration, no fallback
to the permanent legacy offer, no reactivation or historical as-of. The future
sale writer must re-evaluate and reserve within its transaction. Real SQL
regression exercises approved vs newer draft, scope, future schedule, pause,
budget exhaustion and tenant/self denial. No new migration or dependency.

## Phase 19: dynamic sale orchestration on disposable SQL
Recompute a current approved-program quote within the sale transaction, compare
its version/revision, price, reward and month to the expected quote, reserve the
existing POS request key and first-visit claim, invoke the same-transaction
invoice callback, then reconcile paid invoice and allocate the exact reward.
Bound allocation rechecks both customer segments (excluding the referred sale),
branch, invoice, version, revision, reward and month. Legacy synthetic allocation
tests remain supported; no production callers. Tenant-level fixture serialization
is deliberately conservative and is NOT the proposed live locking strategy.
SQL regression covers stale revision, underpayment, rollback, exact replay,
changed request conflict and competing branches for the final program claim.
No actual cashier route, inventory/treasury/mixed payment, invitee code activation,
non-voucher refund integration or production sale writer proof. No new schema.

## Phase 20: authenticated cashier diagnostic boundary
Exact 91140a9 CI and disposable SQL passed. Both existing writers share
preparePosReferral/finalizePosReferral around their actual invoice/payment/
stock/treasury operations. Extract read-only selection/segment/usage entrypoints
from guarded fixtures while retaining the fixture wrappers and guards. New
POST /api/pos/referrals/dynamic-preview is staff-session/branch scoped, JSON-only,
same-origin, bounded input, private no-store, default off (requires draft and
lifecycle flags too; explicit production origin REFERRAL_POS_PREVIEW_ORIGIN).
It returns diagnostics only, no reward balance/owner facts, with checkoutAvailable
and financiallyEnabled always false. Explicit dynamicReferralQuote is rejected
by the real sale route and shared writer guard so it cannot silently fall back
to the legacy 50% path. Actual dynamic financial writes are still fixture-only;
no UI auto-apply, no changes to ordinary sale or old referral pricing, no new
migration/dependency. Real POS integration and production query/index performance
remain release gates. The new route requires staging HTTP verification before use.

## Phase 21: actual writer rollback-only voucher bridge
Exact 49198ae CI and disposable SQL passed. Both real POS transaction cores
now share an explicit dynamic preparation/finalization path restricted to the
existing staging rollback runner, explicit transaction enrollment and exact
flags/database/login checks. Only VOUCHER_BPS is supported. The path locks the
ordinary customer, recomputes selection, compares quote, reserves claim,
validates canonical totals and owned payments, then finalizes paid invoice
allocation and activates invitee code. Existing staging acceptance adds a
rollback-scoped program and uses both writer cores with 35%/25%, single and
owned split if configured, refunds and residue checks. HTTP sales still reject
dynamic quotes; no live activation, no claim that staging is passed. Coin/credit
writes remain fixture only; actual stock and cash accounting and concurrency
need exact-head staging verification. No new migration/dependency.

## Phase 22: actual writer rollback-only variable voucher redemption
Exact fd8c6c0 CI and disposable SQL passed; full staging still pending. Reuse
existing allocation-linked voucher lookup and paid invoice reconciliation.
Both actual writer cores can reserve an active owned voucher at its original
basis-point value before invoice writes, compare quote and canonical price,
validate tenant payments, and consume exactly the original voucher after paid
invoice reconciliation. The same enrolled rollback-only transaction gate and
redemption feature flag apply. Existing refund workflow preserves issued voucher
on source refund and restores the same row on redemption refund. Staging runner
adds 25% redemption/restoration on both writer paths after source refund. Unit
regression covers shared preparation/finalization and forged totals. HTTP sales
still reject dynamic quotes; member wallet and live spend remain unintegrated.
No new migration/dependency. New exact-head CI/staging results required.

## Phase 23: rollback-only EGP credit on both actual writers
Exact 1aa7eb6 CI and isolated SQL passed; full staging was running. Extend
only the enrolled staging bridge to CREDIT_MINOR earnings and fixed-discount
spend. Reuse existing credit aggregate, price, paid-invoice reconciliation and
restoration logic. No new payment method or cash payout. Both writers check
owner, available credit, exact payment and paid invoice/branch before spend.
The existing rollback runner exercises monthly 20/45/75 earnings across three
paid referrals, source refund preservation (provisional credit policy), spending
and restoration before the existing actual refund/delete core, plus residual
checks. A small catalog price may cap the test spend below 30 EGP to preserve
positive payment. Audited HTTP refund snapshot and credit invoice mutation
protection, coins and production concurrency/release remain unresolved; no
live dynamic checkout, new schema, dependency, merge or activation.

## Phase 24: credit invoice mutation and refund boundary
Exact 044f1a2 CI and isolated SQL passed; staging pending. Existing edit guard
now detects any tenant/invoice credit spend even with financial flags off.
Partial credit schema fails closed; pre-migration ordinary invoices retain
existing behavior. Shared audited refund snapshot records immutable spend and
restoration state plus allocation evidence for non-voucher source awards.
Credit purchase restoration and provisional source credit preservation are
permitted only in the already enrolled rollback acceptance transaction;
ordinary HTTP cannot enable them by setting the legacy reversal flag. Existing
DELETE supplies authenticated actor; no new API or live refund activation.
Staging runner now invokes the shared refund boundary instead of independently
restoring credit, and checks pre-refund snapshot. Unit tests cover pre-schema,
partial schema, owner binding, disabled guard, ambiguity, repeat and missing
actor. Actual live audited HTTP, lock ordering/concurrency and coin refund
policy remain release gates; no migration/dependency added.

## Phase 25: rollback-only CUT Coins earning on both actual writers
Exact 4c1d815 five normal workflows passed; financial staging still pending at
inspection. Extend the existing allocation and coin posting services to explicitly
enrolled rollback-only staging transactions, not production or ordinary HTTP.
Reuse TblClientLoyalty and TblLoyaltyPointLedger; no new wallet, migration or
dependency. A stable allocation key and wallet ownership check prevent replay
from issuing another movement; zero additional reward does not create a ledger
row. The existing staging runner tests both writer cores with monthly 20/45/75/75
coins, exact balance and lifetime deltas, payment reconciliation, source audit,
explicit refusal of unapproved coin refunds and zero wallet/ledger residue.
Synthetic wallet provisioning may reveal missing staging schema/defaults.
Coin spend/store entitlement, tier recalculation, concurrent loyalty writers,
commercial source refund/clawback policy and live financial/HTTP acceptance
remain release blockers. No production activation. Exact candidate tests pending.

## Phase 26A: read-only monthly challenge presentation contract
A shared projection now maps an immutable monthly rule and deduplicated gross
allocation progress into reached milestones, next required referrals, incremental
reward, and completion. It preserves reward unit (coins versus minor EGP),
validates tenant, owner, version, business month and ledger consistency, and
never advertises checkout availability. Tests cover tier increments, nonconsecutive
tiers, completion, cross-owner and stale-month denial. No database or HTTP
caller yet, no frontend publication, financial activation or schema change.
Legacy store purchase and POS inventory use need independent atomic settlement
and ownership review before any coin spending release.

## Phase 26B: disposable SQL monthly challenge read model
Read the latest administrative lifecycle and exact immutable draft for an
owned client/program, aggregate current business-month allocation evidence
using the existing program/owner/month index, and feed the shared projection.
Count original gross allocations, not available promotional balance. Validate
claim linkage and reject mixed-version/unit months rather than restarting
tiers. Phase and reversed-claim count are separate from progress; no checkout
promise. Existing disposable SQL scenario asserts 0/20/45/75 EGP progress,
same-request replay, cross-owner/tenant denial, Cairo month rollover and
unchanged gross progress after spending all credit. Explicit fixture clock
only selects the period, not a historical lifecycle snapshot. No public API,
new migration, new dependency or live data read. Exact-head acceptance pending.

## Phase 27A: dynamic campaign analytics read model (disposable SQL)
Bound one tenant-owned program and stored business month, aggregate immutable
allocations by program version and reward unit, and report gross/current
applied/reversed claim counts, distinct referrers per group, positive awards
and reversal rate. Separate promotional EGP minor units, coins and voucher
allocation counts. Never add percentages or infer realized voucher cost,
wallet balance or campaign-specific credit spend. Zero-reward claims remain
qualifying counts without counting another award. Validate source claim
identity/status and reject partial/corrupt data, invalid months and oversized
group sets. Extend the same existing disposable real SQL scenario for credit,
coins, refunded voucher, empty month and cross-tenant rejection. No new
migration, cache, dependency, route or live data read. Current claim status
is not a historical as-of snapshot. Actual dashboard, query plan review,
fraud signals, member authorization and secure settlement remain pending.

## Phase 27B: referral review signals (disposable SQL)
Review-only cohort scan for one owned program and stored business month.
Calculate current reversal ratio with explicit minimum sample size and
daily UTC allocation concentration. Keep UTC-day labeling explicit; this
is neither rolling 24-hour nor Cairo-day behavior. Use exact integer ratio
comparison, return bounded internal owner IDs/counts only and fail closed
on invalid claim links or oversized cohorts instead of silent truncation.
Thresholds are diagnostic inputs, not approved production settings. Pure
tests cover boundaries, low sample, rounded ratio and invalid counts;
existing real SQL scenario covers burst, clean cohort, empty period and
foreign tenant denial. No automatic fraud label, sanctions, reward changes,
migration, worker, new dependency, API or live reads. Query-plan evidence and
admin authorization/review workflow are required before production exposure.

## Phase 28A: unified rewards read model (disposable SQL)
Use the existing credit balance service and ownership lock, existing active
loyalty wallet and referral voucher ledger in the same caller transaction.
Coins are the actual wallet balance (including non-referral activity), credit
is available net of unrestored spends, and voucher rates are exact basis
points. Distinguish legacy 20% vouchers from dynamic awards and validate
allocation ownership/unit/value; reject ambiguous wallets and oversized
voucher sets rather than silently truncating. No spend or redemption
authorization, no member API shape change, no new ledger or dependency.
Extend isolated SQL tests for credit earn/spend/restore, tenant denial,
dynamic 25% voucher and 85.25 actual coins versus 75 referral award.
Store inventory entitlements and authenticated member exposure require
separate verified integration; atomic purchase/fulfillment remains pending.

## Phase 28B: authenticated member reward read contract
Extract the shared SELECT-only reward snapshot and credit arithmetic, retaining
the disposable guard and existing financial write guards. Add a separate
BFF/session-owned GET /api/public/cut-club/referrals/rewards, disabled unless
CUT_CLUB_DYNAMIC_REWARDS_READ_ENABLED=true. No query-selected identity, no
public CORS, no caching, no response change to existing wallet/store routes.
Unlinked/review-required members never query rewards; transaction rechecks
owner and rolls back on failure. POST and OPTIONS remain denied. Route tests
cover disabled/BFF/session/owner/no-store/error/denial boundaries; existing
isolated SQL tests exercise the same shared snapshot. No flag activation,
migration or dependency. Actual authenticated HTTP acceptance, query-plan
review, website BFF and UI integration and coin purchase/fulfillment remain
pending. Do not expose before independent release approval.

## Phase 28C: authenticated reward route integration on disposable SQL
Phase 28B exact-head CI executed its five route tests successfully; the
existing Staging HTTP proof covers POS/refund, not this new member endpoint.
Move session verification and snapshot into the same serializable read
transaction using the already supported transaction argument; no second
identity lookup and no financial writer changes. Security workflow explicitly
includes the dedicated route suite. Extend the existing isolated credit
scenario with a genuine OTP/session/account flow (external provider mocked),
manual fixture link approval, authenticated NextRequest handler, spoofed
query identity, no-store/CORS, restored and exhausted credit, POST/OPTIONS
denial and session revocation. This invokes the route handler with real
local SQL; it does not start a listening HTTP server or prove website BFF
transport. No new migration, dependency, production flag or live data access.
Exact-head tests and independent review remain required.

## Phase 28C correction: combined fixture tenant identity
Exact 1eda855 disposable SQL run 48168181126 failed at startCutClubOtp with
CUT_CLUB_SCHEMA_NOT_READY (8 referral tests passed, 1 failed; 13 December
tests passed). The combined workflow seeds member SQL first, then the
December seed intentionally renames CUT_SALON_TEST to CASHER_BOOT.
The new route scenario incorrectly configured the pre-rename tenant code.
Assert the exact synthetic tenant identity/status and configure the
post-seed code; retain the real session and tenant-code security check.
No production code, migration, guard, or database modification. The
corrected end-to-end scenario still requires exact-head SQL acceptance.

## Phase 29A: existing admin builder analytics integration
Exact 5e31917 CI and disposable SQL passed (9 referrals, 13 December).
Extract the already tested SELECT-only cohort reader; preserve the fixture
guard and use an admin-authenticated serializable read, default off behind
both draft management and REFERRAL_PROGRAM_ANALYTICS_ENABLED. Explicit
program/month only, no query tenant, no caching. Add an on-demand panel to
the selected saved program in the existing builder, strict response
validation and stale request cancellation. Separate EGP credit, coins
and voucher counts, do not call gross issuance realized cost. No polling,
new dependencies, migrations or financial activation. Unit/API tests
added; browser acceptance, authenticated real SQL route acceptance,
query-plan review and exact-head CI remain required. Coin redemption and
member UI are not implemented in this phase.

## Phase 29B: isolated analytics acceptance
Exact e65cb4f CI run 48178314430 passed all eight admin analytics route
tests, nine response validation tests and six member reward route tests.
Disposable SQL run 48178314364 passed nine referral and thirteen December
tests. Exercise the actual admin route, transaction, SQL and response
decoder together in the existing guarded localhost fixture; mock only
the staff authentication boundary, assert denied/foreign/disabled inputs,
empty cohort and all three reward units. Verify gross issuance remains
unchanged after credit consumption and voucher-source refund is reported
as a reversal without deleting issuance. Add four existing happy-dom
component regression cases for explicit loading, month changes, stale
response cancellation, invalid/unavailable data and unmount. No new
production code, dependencies, migrations, polling or deployment.
This is not actual browser transport or real staff authentication;
exact-head CI, browser acceptance and production query-plan review remain
required. Secure coin redemption is not implemented by this phase.

## Phase 30A: review-only signals inside program analytics
Exact cd4a699 CI passed (11 builder/UI, 8 analytics route, 9 response
contract; main regression 1084 passed, 9 skipped) and disposable SQL
passed (9 referral, 13 December). Reuse the guarded SELECT-only cohort
reader and add an admin-only route gated by draft/analytics/review flags.
Review requires explicit bounded thresholds, stored business month,
UTC day labels, private no-store responses and session-owned tenant.
Add an on-demand panel within the selected analytics report, verify
signals against the exact thresholds and cancel stale reads. No names,
phone numbers, automatic sanctions, financial changes, dependency,
migration or polling. Route/contract tests and existing disposable SQL
scenario cover actual review reads with staff auth mocked. Browser
acceptance, real staff auth, query plan and exact-head tests remain
required. Secure coin redemption remains outstanding.

## Phase 30B: review-panel usability and isolated DOM acceptance
Exact b851f9a CI passed (review route 8/8, response contract 7/7,
review policy 4/4; main regression 1099 passed, 9 skipped) and disposable
SQL passed (9 referral, 13 December). The review panel now accepts an
operator-readable percentage with up to two decimal places, converting
by exact decimal digits into the existing integer basis-point contract.
No default thresholds, API change, financial decision or additional
dependency. Four DOM tests cover explicit input, exact conversion,
stale request cancellation, disabled/mismatched results and unmount.
Browser transport and real staff authentication still require acceptance;
secure coin redemption and customer UI remain outstanding.

## Phase 30B correction: decimal input submission
Exact 9548baa CI run 48209168745 failed three activity-review DOM cases
before fetch; the valid values were present and the submit button was
enabled. The 0.01 minimum/step native number input is the suspected
constraint-validation mismatch in happy-dom (0.01 itself submitted).
Use a decimal keyboard text input with a bounded length and retain the
existing exact decimal-digit parser and mandatory threshold validation
on both client and server. Do not bypass the submit interaction in tests.
Extend invalid inputs to cover zero, negative, exponent, excess precision
and nonnumeric text. No changes to SQL, financial policy or auth.
Exact-head CI and browser acceptance are still required.

## Phase 31A: member reward catalog read integrity
Exact 98f9719 CI passed all 15 builder/review DOM tests (previously
three failed), review route 8/8, response contract 7/7 and 1103 main
regression tests (9 skipped); production build passed in CI. Use one
serializable read transaction for session/link, wallet and global
catalog; deny unavailable/forbidden session before catalog/balance
queries and roll back failed reads. Require the mapped tenant catalog
row to be an active service (ProType=serv), not a retail product.
Keep the existing four approved reward IDs, response shape and all
purchase flags false. Tests verify same transaction, strict service
predicate, read-only SQL and failure rollback. No write endpoint,
financial mutation, dependency or migration. Exact-head CI and actual
SQL catalog/browser acceptance remain necessary; customer website BFF
and secure coin redemption are not implemented here.

## Phase 31B: disposable real SQL member catalog acceptance
Exact c187908 all six gates passed, including catalog unit tests 6/6,
main regression 1109 passed/9 skipped, build and staging cleanup.
Extend only the existing localhost-only referral CI seed with minimal
catalog columns and synthetic active service, foreign service, retail
product, stock and unapproved item examples. Exercise the actual
member catalog route with real SQL sessions, unlinked and approved
links, spoofed query scope, bad BFF key, logout, 85.25 earned wallet
balance, service mapping and stock flags. The external OTP provider
alone is mocked for those calls. All purchase flags remain false;
POST/OPTIONS denied and balance/point ledger unchanged. No production
code, schema migration, dependency, financial operation or deployment.
Exact-head CI, actual browser/BFF transport, and secure redemption
remain required.

## Phase 32A: portable member rewards read contracts
Exact a9da4e8 disposable SQL passed 9 referral and 13 December tests
with real catalog route assertions, main CI 1109 passed/9 skipped and
build passed. Add pure reusable response decoders to both existing
read-only member endpoints and validate/allowlist the outgoing payload.
Keep unknown balance distinct from zero, check exact coin precision,
credit arithmetic, voucher uniqueness and units, catalog allowlist,
service mapping and affordability consistency. Never authorize a
purchase, strip unexpected metadata, return existing generic 503 on
invalid payload. Add regression cases in existing test files. No new
dependencies, migration, endpoint or production activation. The
customer website BFF/browser integration remains separate; this is
a portable contract and server boundary, not a completed website.
Secure coin redemption remains outstanding.

## Remaining implementation / release gates
1. Reserve a migration ID against all concurrent draft tracks and live registry;
   preserve released 023/024/031 bytes. Use additive tenant-scoped versioned
   persistence, immutable published snapshots, audit, and concurrency controls.
2. Admin program CRUD, draft preview, publish/pause/version, permission checks.
   Validate authoritative segments/branches/services; no client supplied facts.
3. Unify preview, both POS writers and public member display; lock rule selection,
   eligible pricing and paid claim at commit. Store version and actual earned
   amounts. Existing vouchers retain their terms. Never reinterpret legacy rows.
4. Transactional reward and budget accounting, unique award keys, concurrency
   tests, refund rules and reconciliation. Distinguish credit from cash payouts;
   do not invent a wallet balance outside existing authoritative ledgers.
5. Add explicit policy for program/version changes mid-month, reactivation
   repeat eligibility, multiple programs/stacking, expiration, fraud/approval,
   budget caps, free services, analytics and customer progress. Existing global
   unique first-visit claim rule cannot support repeat eligibility yet.
6. Exact-head staging SQL + both POS writers + HTTP + browser acceptance,
   independent review, production PLAN, verified recoverable backup and explicit
   migration approval. Human merge only. No production flags changed.

No dependency, migration, production configuration, or live financial write
is introduced by phase 1. Simulation output is not a financial entitlement.
