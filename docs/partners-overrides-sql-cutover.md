# Partner financial overrides: SQL cutover (#444)

This is a second release, dependent on #443 being merged and deployed successfully. Do not combine the two production cutovers. The SQL state is one canonical month payload per tenant/branch/month; employee/field rules use existing normalized semantics. SQL stores exact canonical JSON with SHA-256 and keeps an append-only before/after audit in the same transaction as the state change. Empty months are retained as explicit reset records. No fallback to file on SQL errors in the deployed app.

## Production operator checklist
1. Complete #443 and verify the protected state contains the intended financial values. Freeze editing and report viewing through both cutovers until verified.
2. Use the existing production migration control PLAN/APPLY for migration 030 with explicit approval and tested DB/offsite recovery reference. Schema apply does not import.
3. From the reviewed #444 code on the VPS (isolated operator workspace, correct env), run `npx tsx scripts/drvo/partners-overrides-cutover.ts --allow-production` to obtain source hash/count. Verify the protected source's recovery copy and backup reference. Then run the same command with `--apply --writers-frozen --source-sha256=<exact hash> --backup-reference=<verified reference>`. Import is one transaction, refuses existing SQL state, checks byte/hash/count parity, and writes the immutable marker last.
4. Run `npx tsx scripts/drvo/partners-overrides-cutover.ts --allow-production --verify-cutover` before application merge. The application deploy checks parity before build on the first SQL release and all failed first-deploy retries until local health succeeds. Only human approval/merge can deploy.
5. Verify report and edit page match for both branches and prior months. Verify a fixed value, zero, and intentionally dynamic rule through restart and another deploy, using an authorized test/reconciliation procedure. Confirm audit contains actor and before/after; never log actual amounts publicly. Only then unfreeze writes.
6. Include SQL tables in the existing offsite backup/restore policy, test restoration to an isolated DB and reconcile SQL state/audit. Establish alerting for partner route errors and checksum failures through existing monitoring. Keep the old protected file as the defined cutover recovery artifact until verified offsite DB recovery and rollback review; then follow approved retention.

## Rollback
Before activation, keep file authority and do not merge this release. After SQL activation, never deploy a file-only reader or reset the cutover marker. Prefer a forward fix. If rollback is necessary, freeze all writes and plan an authorized audited export/reconciliation from SQL before changing authority. SQL state and append-only audit must remain intact. No agent production access.

## Verification limits
Unit tests, CI, actual staging migration/import/transaction tests, independent review and operator production recovery drill are separate gates. No real database test or backup execution is implied by this PR. SQL stores monthly JSON snapshots, not separate decimal columns; existing financial calculation precision is unchanged.
