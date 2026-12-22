# Cashier / branch-staff catalog

The second tool scope: the first list on the functional map's first-tools tab (فرع واحد، موظف
كاشير). It is separate from the manager catalog because a cashier reads one branch and a manager
reads across branches - different data, different checks - so a turn is given one scope and the
other scope's tools are simply not in its catalog.

| Tool | Route | Checks |
|---|---|---|
| `cashier_branch_active` | `/api/branches/active` | active branch |
| `cashier_my_access` | `/api/permissions/my-access` | session |
| `cashier_day_status` | `/api/day` | authenticated branch |
| `cashier_current_shift` | `/api/shift` | session, active branch |
| `cashier_team_attendance` | `/api/pos/team-attendance` | session, branch operation |
| `cashier_operations_overview` | `/api/operations/overview` | tenant session |
| `cashier_flow_board` | `/api/operations/flow-board` | page `/operations` |
| `cashier_queue` | `/api/queue` | active branch |
| `cashier_bookings` | `/api/bookings` | active branch |
| `cashier_sales_today` | `/api/sales/today` | active branch |
| `cashier_recent_invoices` | `/api/sales/recent-invoices` | active branch |
| `cashier_customer_lookup` | `/api/customers/lookup-phone` | authenticated |
| `cashier_services` | `/api/services` | authenticated |
| `cashier_packages` | `/api/packages` | authenticated |
| `cashier_shift_definitions` | `/api/shift/definitions` | tenant session |
| `cashier_loyalty_clients` | `/api/loyalty/clients` | authenticated |
| `cashier_client_inventory` | `/api/pos/client-inventory` | authenticated |
| `cashier_treasury_balance` | `/api/treasury/balance` | active branch |
| `cashier_treasury_daily_summary` | `/api/treasury/daily-summary` | active branch |
| `cashier_shift_summary` | `/api/shift/summary` | active branch |

Each `checks` entry mirrors the chain the route's own handler runs, in the same order. The gate
applies them before the route is called, and the route runs them again.

`cashier_my_access` is the one route on this list that the proxy treats as public: it returns only
the caller's own access, and the bot needs it to know what the caller can do before it tries
anything. Its check is the session read the handler itself does.

## Registry

`src/modules/agent-tools/catalogs/index.ts` holds the scopes:

```ts
agentToolsForScope('cashier')        // the 20 tools above
agentToolsForScope('manager')        // the 20 manager tools
agentToolsForScope('service_admin')  // service-token-only tools, offered to no assistant turn
agentToolScopeOf(name)          // which scope a tool name belongs to
findAnyAgentTool(name)          // scope-agnostic lookup, used by the executor
```

Names are unique across scopes, so the executor can resolve any tool; what a turn is *offered* is
still decided by its scope. The gate and the wrapped route remain the only things that decide
whether a call is allowed.

## Next

The turn does not yet take a scope: `runAgentToolTurn` accepts any catalogued name, and the caller
supplies the names. Scope selection belongs with the bot entrypoint that decides which set to offer
a given caller - the manager scope for a manager, the cashier scope for branch staff - and it should
land with the first bot behaviour, not before.


## Service-token-only tools (`service_admin`)

A tool that exists for the bridge and for nothing else goes in
`src/modules/agent-tools/catalogs/serviceAdmin.ts`. That catalog is its own scope, so no assistant
turn is offered it (`agentToolsForScope('cashier')` and `('cashier_write')` never contain it), and
the bridge reaches it only when a token names it in `deploy/agent-service-tokens.json`. Every
definition there also sets `serviceAdminOnly: true`, which `runServiceToolCall` enforces on the
identity it mints: a token that runs as branch staff gets `403 ADMIN_REQUIRED` before the route is
called, and the refusal is audited like any other call.

| Tool | Route | What it does |
|------|-------|--------------|
| `booking_create_anonymous` | `POST /api/bookings` | Books a barber for a name with no client: no phone, no customer created. The name is written to `Bookings.Notes` as `الاسم: <name>`; `ClientID` stays NULL. |
| `booking_cancel_anonymous` | `PATCH /api/bookings/[id]` | Cancels one of those bookings. Reads the booking first and refuses when it carries a client, so it can never touch a customer booking. |

`booking_create_anonymous` accepts `empId`, `proId`, `bookingDate`, `startTime` and `displayName`
only; the branch comes from the call envelope. Any client field (`clientId`, `clientPhone`,
`clientName`) is rejected as unknown input, so the anonymous path cannot quietly become a client
path.

It is the one write that sets `shiftRequired: false`. The route it wraps has no shift gate, a booking
moves no money, the POS books without a shift, and the bridge cannot open a shift for itself
(`shift_open` is a write too). Requiring one would make "book زياد at nine" fail whenever the owner
is not already clocked in. Every other write still requires `shiftMoveId`.


## Partner administration (`partnerAdmin`)

`src/modules/agent-tools/catalogs/partnerAdmin.ts` holds the tools that read and change what a
partner sees: the share rows a branch splits its net by, and the manual employee adjustments the
report applies before a partner sees it. They register into the `service_admin` scope, so no
assistant turn is offered one, and the writes also set `serviceAdminOnly`, which the bridge enforces
against the minted identity.

| Tool | Route | Risk |
|------|-------|------|
| `partner_shares_list` | `GET /api/admin/partners/shares` | read |
| `partner_share_create` | `POST /api/admin/partners/shares` | write, approval |
| `partner_share_update` | `PATCH /api/admin/partners/shares` | write, approval |
| `partner_share_end` | `DELETE /api/admin/partners/shares` | write, approval |
| `admin_partners_overrides_save` | `PUT /api/admin/reports/partners-overrides` | write, approval |

The report reads already existed and are unchanged except for their page check: `report_partners`,
`report_partner_expense_details` and `report_partner_store_income` now check
`/admin/reports/partners`, the page a partner can actually open, instead of the generic
`/admin/reports`.

### The branch is the call envelope, not an input

The three report tools and `partner_shares_list` take no branch parameter, and adding one would not
work: `runServiceToolCall` drops any `branchId` (or `branch_id`) from a tool's query and body before
the route runs, so one branch can never read or write another while the audit row records the
token's branch. The branch a call reaches is the one in the call envelope, `{"tool":...,
"branchId":1,...}`, which must be a branch the token holds. The routes resolve the active branch
from the minted session, so the envelope is what selects it.

### `dryRun`: prove a write without writing

Every partner write accepts `dryRun: true`. The route runs the same validation the real write runs
and returns the before/after pair it would produce, touching no row. For a tool with
`dryRunSupported: true`, the bridge lets a dry run past the approval gate and the shift gate, because
a dry run commits nothing; the call is still audited with actor `instinct`.

A real write is refused until the token names it in `approvedWrites`, and still needs an open shift
for the identity it runs as (`shiftMoveId`). A write that would leave the branch's share set short
of 100% is refused with `409` unless the caller sends `acknowledgeInvalidTotal: true`, which is how
a rebalance that takes more than one call is allowed to land.

### Management fee

`partner_fee_get` and `partner_fee_set` read and change the fee the settlement deducts before the
split. It is stored in `dbo.TblBranchPartnerManagementFee`
(`db/migrations/add-branch-partner-management-fee.sql`): a row per period, `BranchID` NULL for every
branch that has none, the newest row covering the report date winning. With no row, or with the table
not migrated yet, `resolvePartnersManagementFee` answers with the rule the code shipped with (5%, and
10% from December 2026) and says so in `note`; that is why the code can ship before the migration.

`partner_fee_set` opens a period and, unless `closePrevious` is false, ends the open period the day
before, so "10% from March" is one call and never leaves two periods overlapping. It takes `dryRun`
like every other partner write.

The partners report response carries `managementFeePercent` and `managementFeeSource` for the period,
and the settlement screen uses that value instead of the rule, so a configured fee and the screen can
never disagree.

## Staff-user administration (`userAdmin`)

`src/modules/agent-tools/catalogs/userAdmin.ts` holds the tools that add, change and remove a staff
login. They register into the `service_admin` scope, so no assistant turn is offered one, and all
three set `serviceAdminOnly` and `requiresApproval`: the bridge refuses a token that mints a
branch-staff identity, and a real write runs only when the token names it in `approvedWrites`.

| Tool | Route | Risk |
|------|-------|------|
| `user_create` | `POST /api/users` | write, approval |
| `user_update` | `PUT /api/users/[id]` | write, approval |
| `user_delete` | `DELETE /api/users/[id]` | write, approval |
| `user_restore` | `POST /api/users/[id]/restore` | write, approval |

The routes are the users screen's own routes, unchanged in what they accept: the tools map their
fields onto the names that screen sends (`UserName`, `loginName`, `Password`, `UserLevel`,
`ShiftID`), and the branch is the call envelope, never an input. Every tool takes `dryRun`, which
runs the same validation and returns the before/after pair, writing nothing; `user_create` also
reports `conflict: LOGIN_NAME_TAKEN` when the login name is already in use.

### Delete is reversible, and it cannot strand a tenant

`user_delete` is a soft delete (`isDeleted = 1`). The row keeps its login name, level and branch
access, and `user_restore` (`POST /api/users/[id]/restore`, the same `users.edit` permission) sets
the flag back, so whoever can see the delete in the trail can undo it. The users screen still has no
restore control - that is a UI change nobody asked for - so the way back is this route.

Two deletes are refused before anything is written: the account the call runs as, and the last
remaining admin in the tenant. The second keeps the restore route reachable: with no admin left
there is nobody who could sign in to call it.

### The password never reaches the trail

A staff login needs a password, and a bridge call's arguments go through the audit path. The bridge
stores no argument values - it stores a SHA-256 of the canonical argument object - but a hash of a
password is still a password fingerprint: a short one falls to an offline dictionary, and two calls
that carried the same one produce the same hash. So the two tools that take a password declare it
in `secretFields`, and `redactAgentToolArgs` replaces it with `***REDACTED***` before the hash is
taken. Anything whose key looks like a secret (password, secret, token, api key, authorization,
cookie) is masked the same way even when a tool forgets to declare it.

The value still reaches the route, which is the only place that hashes it into `TblUser.Password`.
It never comes back: the routes answer with `readUserView`, which does not select the password
column, so neither the response nor the before/after pair in the trail can carry it. The change
itself is recorded in the sensitive-action trail (`create_user`, `update_user`, `delete_user` in
`sensitiveActionRegistry`) with those same before/after views and `changedFields`.
