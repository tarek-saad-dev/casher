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
agentToolsForScope('cashier')   // the 20 tools above
agentToolsForScope('manager')   // the 20 manager tools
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
