# 049 — remove the user-tools proof account (UserID 1027)

Prepared 2026-12-22, **not submitted for approval**. Tarek approves production migrations once, in
one message, so this waits with the other pending ask (the branch partner management fee table)
until he has said yes.

## What it does

The user-tools proof on the bridge created one throwaway staff login on production to prove
`user_create` / `user_update` / `user_delete` / `user_restore` end to end:

| | |
|---|---|
| UserID | 1027 |
| Login name | `instinct.probe.210533` |
| Level | user |
| State | soft-deleted (`isDeleted = 1`), cannot sign in, hidden from the users list |

A soft delete keeps the row and the `TenantMembership`, which is right for a removed employee and
wrong for a probe. This migration removes the four rows the probe left: branch access, the
`LegacyIdMap` staff_user row, the membership, and the `TblUser` row.

It is guarded by the login name and by the deleted flag, so it cannot touch a different account that
happens to hold id 1027, and it is idempotent.

## How it goes through

1. Open a PR from this branch against `main`. It must stay open.
2. On a `migration-control` branch, commit `.github/drvo-migration-command.json` with the PLAN
   command (action PLAN, requested_by tarek-saad-dev, this PR number and head sha, the manifest
   digest the tool reports, migrations ["purge-probe-user-1027"], a backup reference, and the
   approval marker). Pushing that branch runs DRVO Production Migration Control, and it only runs
   for `tarek-saad-dev` as the actor. PLAN first, then APPLY with the digest it reports.
3. Merge the PR afterwards so `main` and the applied ledger agree.

Nothing here should be applied without his own words, and nothing in the application depends on it:
the account is already invisible and inert.
