# Agent tool sinks

One row per tool call and one row per escalation, written by whichever sink configuration selects.
The log line stays the default in every environment; the SQL sinks exist so the trail survives log
rotation and can be queried per tenant.

## Configuration

| Variable | Values | Default | Effect |
|---|---|---|---|
| `AGENT_TOOLS_P1` | `true` / `1` / `yes` / `on` | off | The Phase 1 flag. Off means nothing in this module runs and no SQL sink is selected. |
| `AGENT_TOOL_AUDIT_SINK` | `sql` | `log` | Where the per-call audit line goes. |
| `AGENT_TOOL_ESCALATION_SINK` | `sql` | `log` | Where the escalation record goes. |

Selection rules, all fail-safe:

- The SQL sink is chosen only when `AGENT_TOOLS_P1` is on **and** the matching variable is `sql`.
  With the flag off there is no new SQL traffic at all, whatever the sink variables say.
- Any other value, including empty, a typo or `postgres`, means the log sink. Nothing guesses.
- Audit and escalation move independently, so a half-migrated environment is a valid state.

## What a row contains

`dbo.TblAgentToolAudit` gets the same fields the log line already emitted: audit id, contract and
catalog version, timestamp, tool, status, HTTP status, error code, argument **hash**, duration, user,
tenant, branch, request id. Argument values are never written, only the sha256 of the canonical
argument object, so a customer name, phone number or amount cannot end up in the trail.

`dbo.TblBotEscalation` gets the escalation contract: reason, tag, the requester's bounded text, the
refusal, screen, session, turn id, request id, the attempted calls as JSON, ticket reference, and
status `open`.

Every string is clipped to its column width before it is bound, so one long refusal or request id
cannot turn a recorded call into a failed insert. A tenant id that is not a GUID is refused rather
than written as null: a row with no tenant would be invisible to tenant-scoped reads, which is worse
than a loud failure.

## When the sink itself fails

| Tool risk | Audit write fails | What the caller sees |
|---|---|---|
| read | result kept | the real result, plus one `agent_tool_audit_failed` log line |
| write | result refused | HTTP 503, `AUDIT_UNAVAILABLE` |

Why: a read changed nothing, so losing its result to a sink hiccup is a worse outcome than a missing
row. A write that cannot be recorded cannot be proven afterwards, so the caller must not be told it
succeeded.

Escalation writes follow the same principle for the turn: a failed escalation write is logged as
`agent_escalation_write_failed` and the turn still returns its results, with `escalationId: null`
rather than an id pointing at a row that does not exist.

**Ordering caveat for the first write tool.** The audit record is written after the route runs, so
refusing the result does not undo the mutation. A genuinely fail-closed write needs the record
written before the route with a completion update after it. Phase 1 has no write tools, so this is
policy waiting for its first caller, not a live path.

## Turning it on for one branch

The flag is process-wide, not per branch or per tenant: `AGENT_TOOLS_P1` switches the module on for
the whole process. Per-branch reach comes from the permission gate, which re-runs the caller's own
checks at call time, so a pilot branch is a pilot because the pilot's users are the only ones whose
sessions pass the gate on the tools you expose, not because the flag is scoped.
