# Agent tools — Phase 1 foundation

Read-only foundation for the ops bot: a tool catalog, a permission gate that re-checks the caller
at call time, and one audit line per call. Nothing here changes an existing route, permission
helper or behaviour, and the whole surface is inert until `AGENT_TOOLS_P1` is on.

## What is in this change

| File | Purpose |
|---|---|
| `src/modules/agent-tools/types.ts` | Tool, check, input and route-invoker contracts; catalog version; per-turn cap |
| `src/modules/agent-tools/catalog.ts` | The 20 manager read tools |
| `src/modules/agent-tools/inputSchema.ts` | Dependency-free validation of declared inputs |
| `src/modules/agent-tools/permissionGate.ts` | Re-runs the caller's checks through the existing helpers |
| `src/modules/agent-tools/audit.ts` | One audit line per call, pluggable sink |
| `src/modules/agent-tools/routeLoaders.ts` | One adapter per route, calling the route's own `GET` |
| `src/modules/agent-tools/execute.ts` | Flag → budget → catalog → input → gate → route → audit |
| `src/modules/agent-tools/featureFlag.ts` | `AGENT_TOOLS_P1`, off by default |

No existing file is modified.

## The 20 tools

The first list on the sheet's `أول ٢٠ أداة للبوت` tab, second block (مدير متعدد الفروع). Every one
is a GET route already classified "قراءة" in the functional map and already carrying an explicit
session or branch check.

| Tool | Route | Checks |
|---|---|---|
| `admin_branches_list` | `/api/admin/branches` | branch admin |
| `admin_branch_readiness` | `/api/admin/branches/[id]/readiness` | branch admin |
| `day_history_list` | `/api/day/history` | active branch |
| `admin_full_day_report` | `/api/admin/reports/full-day` | page `/admin/reports/full-day` |
| `reports_monthly` | `/api/reports/monthly` | page `/reports/monthly` |
| `treasury_group_daily` | `/api/treasury/group-daily` | super admin |
| `treasury_period_summary` | `/api/treasury/period-summary` | active branch |
| `payroll_daily` | `/api/payroll/daily` | page `/admin/hr` |
| `payroll_monthly` | `/api/payroll/monthly` | tenant session |
| `admin_hr_daily_payroll_readiness` | `/api/admin/hr/daily-payroll/readiness` | page `/admin/hr`, branch operation |
| `admin_hr_employee_ledger` | `/api/admin/hr/employee-ledger` | page `/admin/hr`, branch operation |
| `admin_attendance_list` | `/api/admin/attendance` | tenant session, branch operation |
| `admin_hr_employee_monthly_sheet` | `/api/admin/hr/employee-monthly-sheet` | page `/admin/hr`, branch operation |
| `admin_partners_real_report` | `/api/admin/reports/partners-real` | page `/admin/reports/partners-real` |
| `admin_partners_overrides_list` | `/api/admin/reports/partners-overrides` | page `/admin/reports/partners-overrides`, active branch |
| `admin_audit_log_list` | `/api/admin/audit-log` | tenant session |
| `admin_approvals_list` | `/api/admin/approvals` | tenant session |
| `admin_inventory_dashboard` | `/api/admin/inventory/dashboard` | admin, branch operation |
| `admin_hr_late_deduction_cases` | `/api/admin/hr/late-deduction/cases` | page `/admin/hr`, branch operation |
| `admin_store_stats` | `/api/admin/store/stats` | page `/admin/cut-club` |

`admin_partners_overrides_list` exposes the GET only. The route's PUT, which writes overrides, is
not in the catalog.

## How a call runs

1. **Flag.** `AGENT_TOOLS_P1` off ⇒ refused with `AGENT_TOOLS_DISABLED`, and still audited.
2. **Budget.** `AgentToolTurnBudget`, 3 calls per turn, mirroring `MAX_AI_TOOL_CALLS_PER_TURN` in the
   messaging read-tool registry.
3. **Catalog.** Unknown names are refused. The catalog is the allowlist; there is no fallback.
4. **Input.** Declared fields only. Unknown keys, bad dates, bad integers and control characters are
   rejected before anything runs.
5. **Gate.** The caller's own checks, run at call time through `requireTenantSession`,
   `requirePageAccess`, `requireAdmin`, `authenticate`, `requireActiveBranchContext`,
   `requireBranchOperationAccess` or `requireBranchAdminAccess`. No cached role, no bot exemption.
6. **Route.** The route's real `GET` handler runs in-process with the caller's headers, so the
   route's own checks, tenant guards and serialisation all apply a second time.
7. **Audit.** Exactly one line, whatever happened.

## The audit line

```
auditId, at, tool, catalogVersion, userId, tenantId, branchId,
argsHash (sha256 of canonical args), status, httpStatus, errorCode, durationMs, requestId
```

Argument values are never stored: the hash proves two calls were identical without putting customer
names, phone numbers or amounts into a log sink.

Phase 1 writes the line through the existing structured logger (`scope: "agent-tools"`), so this
change needs no migration. `AgentToolAuditSink` lets a SQL sink be added later without touching call
sites; that table and its migration belong to the phase that turns the bot on.

## Turning it on

Nothing calls `executeAgentTool` yet. The next piece adds the bot entrypoint and sets
`AGENT_TOOLS_P1=true` for the environment it runs in. Until then the module is dead code behind a
flag, and `main` behaviour is unchanged.

## Tests

`src/modules/agent-tools/__tests__/`:

- `agentToolCatalog.test.ts` — 20 tools, unique names, GET-only, every `routeModule` resolves to a
  real file exporting `GET`, `routePath` and `routeModule` describe the same file, path parameters
  match the route placeholders, loaders and catalog agree, cap is 3.
- `agentToolInputSchema.test.ts` — required fields, unknown keys, integers, calendar dates, enums,
  control characters, path filling.
- `agentToolAudit.test.ts` — canonical JSON, hash stability, no argument values in the line,
  duration clamping.
- `agentToolExecute.test.ts` — flag off, unknown tool, invalid input before the gate, gate denial
  without loading the route, success path with forwarded headers and validated query, path
  parameters, route 403 and 500, turn budget, audit-once when the route throws.

## Known limits

- The audit sink is the log, not a table. That is deliberate for an additive first piece.
- Tools call routes rather than extracted use cases. It keeps the checks identical; the cost is one
  extra in-process request per call. If that shows up in latency, the fix is to extract use cases
  route by route, with the route kept as the only HTTP entry.
- Only the manager read list is covered. The cashier/employee list on the same tab is a separate
  scope with different checks and is not part of this piece.
