# Escalation contract

When the bot cannot act it does not improvise and it does not stay silent. The turn writes one
escalation record that describes the failure, so the developer bot picks up a described problem
instead of reconstructing a turn from logs.

## When a record is raised

One record per turn, on the first result that means the bot could not act:

| Reason | Raised by |
|---|---|
| `no_tool` | the requested operation is not in the catalog |
| `permission_denied` | the caller's own checks refused, in the gate or in the route |
| `invalid_input` | the request did not match the tool's declared schema |
| `route_error` | the wrapped route failed or threw |
| `turn_limit` | the turn ran out of its 3-call budget |
| `unsupported_write` | a write was asked for and no write tool is exposed yet |

A successful turn raises nothing. A turn where the flag is off raises nothing - that is a
configuration state, not a request the bot failed to serve.

## What a record carries

```
escalationId, contractVersion, at, reason, requested, attempted[], refusal, screen,
session{userId, tenantId, branchId}, turnId, requestId, tag, ticketRef
```

- `requested` is what the requester asked for, in their words, cleaned of control characters and
  bounded to 500 characters.
- `attempted` lists every tool call the turn made with its outcome code and HTTP status, so the
  developer bot sees the whole turn, not only the call that failed.
- `refusal` is the message the caller would have seen, verbatim from the gate or the route.
- `tag` groups records: `<reason>:<tool or screen>`.
- `ticketRef` stays null until a ticket store writes one back.
- Argument values are **not** in the record. They are already hashed in the audit trail; a ticket
  does not need customer names, phones or amounts to describe what failed.

## Lifecycle rules

1. **A ticket is a description, not an authorization.** Raising one changes nothing about what the
   bot may do next; it still runs as the caller, with the caller's checks.
2. **A ticket never becomes code by itself.** The developer bot's change goes through a branch, CI
   and the same gates as any other change. An escalation cannot merge or deploy anything.
3. **Merging and deploying follow CI, not a person.** Per the owner's decision, a verified routine
   change may merge once CI is green; the escalation ticket is not an approval step, and it is not
   a reason to skip a red run.
4. **Nothing in a ticket leaves the tenant.** The record carries ids, codes and the requester's own
   words; it is not a place to paste a response body, a customer record or a database row.

## Storage

Phase 1 writes the record through the structured logger (`scope: agent-tools`, event
`agent_escalation`), so this change needs no migration. The sink is `AgentEscalationSink`; a SQL
sink plugs in without touching call sites.

The table the SQL sink will use - deliberately **not created** by this change, because a migration
is its own decision with its own review:

```sql
CREATE TABLE dbo.TblBotEscalation (
  EscalationID      UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
  ContractVersion   INT              NOT NULL,
  CreatedAt         DATETIME2(3)     NOT NULL,
  Reason            NVARCHAR(32)     NOT NULL,
  Tag               NVARCHAR(160)    NOT NULL,
  Requested         NVARCHAR(500)    NULL,
  Refusal           NVARCHAR(400)    NULL,
  Screen            NVARCHAR(200)    NULL,
  UserID            INT              NULL,
  TenantID          UNIQUEIDENTIFIER NULL,
  BranchID          INT              NULL,
  TurnID            NVARCHAR(64)     NULL,
  RequestID         NVARCHAR(64)     NULL,
  Attempted         NVARCHAR(MAX)    NOT NULL,  -- JSON array of {tool, code, httpStatus}
  TicketRef         NVARCHAR(64)     NULL,
  Status            NVARCHAR(24)     NOT NULL   -- open | taken | closed
);
```

## Tests

`__tests__/agentToolEscalation.test.ts` covers the reason mapping, the record shape, the bounded
requester text and the tag. `__tests__/agentToolTurn.test.ts` covers the turn raising exactly one
record on a denial, raising none when every call succeeds, and reporting `turn_limit` when the
budget runs out.
