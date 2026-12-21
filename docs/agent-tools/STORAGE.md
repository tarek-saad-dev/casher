# Agent tool storage (prepared, not applied)

Two tables back the agent tool trail once the SQL sinks ship:

| Table | Written by | Replaces |
|---|---|---|
| `dbo.TblAgentToolAudit` | the audit sink for `executeAgentTool` | the `agent_tool_call` log line |
| `dbo.TblBotEscalation` | the escalation sink for `runAgentToolTurn` | the `agent_escalation` log line |

Until this migration is applied, both records go to the structured logger. The sinks are already
interfaces (`AgentToolAuditSink`, `AgentEscalationSink`), so switching them over is a one-line
change per sink and no call site moves.

## Migration 030 — agent-tool-storage

- **File**: `db/drvo-migrations/030-agent-tool-storage/schema.sql`
- **Manifest**: `scripts/drvo/migrations/030-agent-tool-storage.ts`, id 30, depends on `platform-core`
- **Kind**: schema
- **Risk**: LOW — two new tables and their indexes; no existing table, column or row is touched, and
  there is no foreign key into existing data
- **Lock profile**: short — the only locks are the creation of two tables and six indexes
- **Backup required**: no — nothing existing is modified, so there is no data to restore

## What it runs

One batch, guarded so a re-run is a no-op:

1. `SET XACT_ABORT ON`, a database-name guard, `BEGIN TRANSACTION`.
2. `CREATE TABLE dbo.TblAgentToolAudit` if absent — one row per tool call: id, contract and catalog
   version, timestamp, tool, status, HTTP status, error code, argument hash, duration, user, tenant,
   branch, request id. Checks keep the status inside the known set and the argument hash hexadecimal.
3. `CREATE TABLE dbo.TblBotEscalation` if absent — one row per escalation: id, contract version,
   timestamp, reason, tag, requested text, refusal, screen, user, tenant, branch, turn id, request
   id, the attempted calls as JSON, ticket reference, status. Checks keep the reason inside the known
   set, the status inside `open`/`taken`/`closed`, and the JSON column valid JSON.
4. Six indexes if absent: by time, by tenant, by tool, and by status/tag for the escalation queue.
5. `COMMIT TRANSACTION`.

The verify hook after apply asserts both tables exist.

## Rollback

`DROP TABLE dbo.TblBotEscalation; DROP TABLE dbo.TblAgentToolAudit;` and, if the application commit
is still live, revert it first so nothing keeps writing. No pre-existing data is lost: the tables did
not exist before, and no other object references them. There is no down-migration script in this
repo's runner, which is why the rollback is written down here rather than executed by tooling.

## Before this is applied

The SQL sinks do not exist yet, so applying this migration early is harmless but pointless: the
tables would sit empty until the sink change lands. The natural order is approval, then the sink
change (reads and writes behind the existing interfaces), then the tables fill.
