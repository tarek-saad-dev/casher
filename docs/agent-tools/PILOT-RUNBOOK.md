# Pilot runbook

One branch, read tools only, behind the flag. Everything below is reversible from the environment
file; nothing needs a deploy of new code.

## 1. Before the first call

The switch is the **Agent Tools Pilot Switch** workflow (`.github/workflows/agent-tools-pilot-switch.yml`),
run manually from Actions with `action=enable` and `branch_ids=<the pilot branch id>`. It sets these
four keys in `/home/casher/app/.env.local`, restarts `casher`, and asserts that the running process
picked them up:

```
AGENT_TOOLS_P1=true
AGENT_TOOL_AUDIT_SINK=sql
AGENT_TOOL_ESCALATION_SINK=sql
AGENT_TOOL_PILOT_BRANCH_IDS=<the pilot branch id>
```

It writes a timestamped backup of the file first, touches no other key and no other file, and prints
the values in the job log. `action=disable` is the rollback: it removes the four keys and sets
`AGENT_TOOLS_P1=false`.

Branch ids in production: **1 = GLEEM (جليم – سابا باشا)**, **3 = CAMP_CAESAR (كامب شيزار)**.

- `AGENT_TOOL_PILOT_BRANCH_IDS` is the fence: the caller's own active branch must be in the list or
  the call is refused with `BRANCH_NOT_IN_PILOT` before any data is read. Unset means no fence, so do
  not leave it empty during a pilot. A session with no active branch is refused while the fence is set.
- Set the sink variables as well, or the trail stays in the application log.
- Check once that the app's SQL user can insert into both tables before the pilot, not during it.

## 2. After the first real call

```sql
SELECT TOP 5 AuditId, CreatedAtUtc, ToolName, Status, BranchId, UserId, RequestId
FROM dbo.TblAgentToolAudit ORDER BY CreatedAtUtc DESC;

SELECT TOP 5 EscalationId, CreatedAtUtc, Reason, Tag, Status
FROM dbo.TblBotEscalation ORDER BY CreatedAtUtc DESC;
```

- A row in `TblAgentToolAudit` for the tool the bot called, with the pilot's `BranchId`, `Status`
  `success`, and a `RequestId` that matches the turn.
- No `agent_tool_audit_failed` lines in the application log. If they appear, the insert is failing
  and reads are still working by design: the trail is the thing that is broken, not the bot.
- `TblBotEscalation` stays empty on a clean first call. Rows there mean the bot could not act, which
  is the signal to read the `Refusal` and `Attempted` columns.
- A call from another branch returns `BRANCH_NOT_IN_PILOT` and writes no audit row for a route call
  (the refusal itself is audited as `denied`). That is the fence working.

## 3. Three things most likely to break on day one

1. **No session at the endpoint.** `POST /api/agent/tools/turn` authenticates with the caller's own
   session cookie. A bot that calls it server-to-server has no cookie and gets 401 on every call.
2. **The fence is wrong.** A branch id that does not match the pilot user's active branch, or an
   unparseable value, refuses every call with `BRANCH_NOT_IN_PILOT`. Fail-closed, but it looks like
   the bot is dead.
3. **The turn cap.** Three tool calls per turn is tight. Real questions will hit `TOOL_CALL_LIMIT`
   and escalate `turn_limit`; that is the cap working, not a bug.

Also worth watching: a slow report tool runs its real query in-process with no per-tool timeout, and
each call adds one insert to the same pool the POS uses.

## 4. Rollback

Run the same workflow with `action=disable`. It removes the four keys, sets `AGENT_TOOLS_P1=false`,
restarts, and verifies. The endpoint returns a plain 404 again, no schema change is needed, and rows
already written stay in both tables.

## The panel, once the flag is on

The assistant sits inside the POS screen (`/income/pos`) as a floating button in the corner. It
renders nothing at all while the flag is off or the caller has no session, so a pilot that is
switched off leaves no trace on the screen.

A first real question looks like this: the cashier taps the button, types something like "اعرض لي
حضور اليوم" or "مبيعات الفرع النهارده", and gets a short Arabic answer with a strip of chips naming
the read tools that ran. If a tool was refused, the answer still arrives with an amber box saying why
in Arabic, and the chip for that tool is red.

Under the hood: the model proposes at most a few read tools, the turn endpoint executes them as the
signed-in cashier (same gate, same pilot fence, same audit row as any other tool call), and the model
answers from their results. Two model rounds maximum, twenty seconds for the whole turn, three tool
calls per turn.
