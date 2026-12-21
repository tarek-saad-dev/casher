# Agent tools — the turn entrypoint

`POST /api/agent/tools/turn` is the bot's single way in. It is the piece that makes
`AGENT_TOOLS_P1` meaningful; the flag stays off by default and this change does not turn it on in
any environment.

## Shape

```
POST /api/agent/tools/turn
{ "toolCalls": [ { "name": "admin_branches_list", "input": {} } ] }
```

```json
{
  "ok": true,
  "turnId": "…",
  "caller": { "userId": 7, "tenantId": "…", "branchId": 3 },
  "budget": { "limit": 3, "used": 1, "remaining": 2 },
  "requested": 1,
  "truncated": false,
  "results": [ { "ok": true, "tool": "admin_branches_list", "status": 200, "data": {} } ]
}
```

## Rules

- **Inert when the flag is off.** A plain `404`; nothing authenticates and no tool is read. The
  route does not advertise itself.
- **Session first.** The handler calls `requireTenantSession` itself and maps the session to a
  caller, then hands that caller to the turn. It makes no authorization decision: each tool
  re-runs the caller's own checks in the gate, and the wrapped route runs them again. The gate is
  called in the handler itself, not behind a helper reference, so the DRVO-013 route-auth guard
  sees it.
- **One budget per turn.** `runAgentToolTurn` creates the only `AgentToolTurnBudget`. Calls past
  the cap come back as `TOOL_CALL_LIMIT` results in the same envelope, so a caller can see what was
  refused rather than guessing.
- **Request ceiling.** At most `MAX_TOOL_CALLS_PER_REQUEST` (10) calls per request, above the turn
  cap of 3, so a malformed client cannot flood the endpoint.
- **The turn itself does not fail on a tool refusal.** A denial, an invalid input or a route error
  is a result with its own status; the envelope stays `200` and `ok: true`. Only a bad request
  (400), a missing session (401) or the flag being off (404) fail the turn.
- **Headers pass through.** The inbound `cookie`, `authorization` and `x-request-id` are forwarded
  to the route, so the route sees the same caller the gate checked.

## Files

| File | Purpose |
|---|---|
| `src/app/api/agent/tools/turn/route.ts` | HTTP: session, JSON body, envelope |
| `src/modules/agent-tools/turn.ts` | Flag, body validation, one budget, the call loop |

`turn.ts` is deliberately free of Next imports: the route owns the session and passes an
`authenticate` function in, which is what makes every case below testable without HTTP.

## Tests

`src/modules/agent-tools/__tests__/agentToolTurn.test.ts` covers: flag off, unauthenticated, body
that is not an object, no tool calls, more calls than the request ceiling, a malformed tool name,
one successful tool with the caller context and budget, five calls against the real executor
stopping at the cap, and a tool denial returned as a result.

## Still missing before the bot can act

- The escalation contract: the ticket the bot raises when it cannot act. Writes should not be
  exposed before that exists.
- `TblAgentToolAudit` and its SQL sink, so audit lines survive log rotation.
- A CI step that typechecks changed files. The repo currently skips typecheck entirely
  (`ignoreBuildErrors` plus a note step), so a new module's types are only proven by review.
