# P0 partners financial adjustments — rollout and rollback

The production application checkout is /home/casher/app. Financial overrides are stored at /home/casher/.local/state/casher/partners-employee-overrides.json, not the tracked JSON. A missing/corrupt production file is an error, never a reset to defaults. The existing JSON format, branch/month scopes and dynamic-rule semantics are retained. Subsequent deployments refuse to re-import repository defaults if durable state is missing. This is a narrow incident hotfix, not the planned SQL/audit migration.

## First rollout (human operator)
- Freeze edits in /admin/reports/partners-overrides across all sessions before merging. Do not resume until the production deployment and report verification succeed.
- Verify the existing live JSON is the intended state; if prior deployments already reverted it, reconcile against a verified backup or authorized records. Do not import repository seed over a known live copy.
- Verify a recoverable protected offsite backup of the frozen live financial JSON before merge. The deployment now refuses its first import unless a one-use approval marker contains the exact SHA-256 of that verified source. The marker is not a backup. As the human VPS operator, only after the above checks:
  ```bash
  sudo -u casher mkdir -p -m 700 /home/casher/.local/state/casher
  sudo -u casher bash -c 'umask 077; sha256sum /home/casher/app/data/partners-employee-overrides.json | cut -d " " -f 1 > /home/casher/.local/state/casher/.partners-first-import-approved'
  ```
  The updated workflow excludes the source from rsync, then the deploy script validates the approved hash and copies the existing file to persistent state before git reset. The marker is removed after a healthy first deployment. No production DB access is required.
- Keep edits and report viewing paused during the first cutover. If an import or deployment fails after the state file was created, do not delete or replace it; reconcile the state against the verified backup before retrying.
- Verify the external file exists, is readable/writable by casher, and matches the intended branch/month rules. Check service health and report display; compare known fixed values before and after a reload and application restart. Keep edits frozen if anything fails.
- Use the controlled partners report. A static rule remains fixed; intentionally dynamic rules follow the live amount.
- Include the external state file in the existing protected backup policy with defined retention. Never store live financial data in Git.
- If a process crash leaves the .lock directory, an operator may remove the empty lock only after verifying no writer is running. Do not delete the state file.

## Rollback
Prefer a forward fix. Rolling back to a version that reads the tracked JSON is unsafe unless the operator freezes edits, verifies the external state, ensures legacy path points to the external state AFTER all checkout operations, and confirms the old app reads the same data before resuming. Never copy the tracked seed over the canonical state.

## Verification
The mandatory CI job runs focused store, API, math and partners report tests on every PR; it also runs bash -n deploy/deploy-casher and a production build. Independent review is required. Production rollout requires human merge and post-deploy validation. The file lock plus per-month revision prevents overlapping writes and stale form submissions.
