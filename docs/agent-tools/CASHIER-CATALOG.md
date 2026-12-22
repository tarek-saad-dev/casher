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
