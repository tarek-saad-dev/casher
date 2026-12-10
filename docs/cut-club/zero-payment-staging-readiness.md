# CUT CLUB zero-payment staging readiness

Not a production migration. Do not auto-run. Flags remain off by default.
Before preparing any change, execute `docs/cut-club/sql/staging-readiness-report.sql`
using the existing private staging connection. It is read-only and refuses the
production database/login. It reports schema, trigger and earn procedure hashes,
branch and payment readiness, service mappings and aggregate voucher counts;
no customer identities, codes, credentials or row mutations. BLOCKED means stop.
The report uses only a local table variable and SELECT queries; `BLOCKED_SCHEMA`
or `BLOCKED_COMPATIBILITY` stops further inspection. `PaymentReadiness` also checks
the unique reserved method and separation from split-clearing. A completed report
may still contain BLOCKED rows. A metadata PASS is not approval to enable flags or proof of live checkout.
The query intentionally distinguishes the pre-patch and post-patch states.
Review the actual staging trigger (not the representative CI fixture) using a
read-only query as drvo_agent on last132_agent:

```sql
SELECT DB_NAME() AS Db, SUSER_SNAME() AS LoginName;
SELECT CONVERT(varchar(64),HASHBYTES('SHA2_256',OBJECT_DEFINITION(object_id)),2) AS TriggerHash,
       is_disabled, OBJECT_DEFINITION(object_id) AS Definition
FROM sys.triggers WHERE object_id=OBJECT_ID(N'dbo.InsCashMoveSales');
SELECT PaymentID,PaymentMethod FROM dbo.TblPaymentMethods
WHERE TenantId='413d433e-f36b-1410-8820-009ec495c7e1'
AND PaymentMethod IN (N'بدون تحصيل - CUT CLUB',N'بدون تحصيل - عرض ديسمبر');
```

Review the exact trigger, all financial side effects and the existing December guard.
Ensure a recoverable staging backup and reviewed rollback to its exact definition.
The independent payment method must be provisioned by an approved DBA separately.
No guessed IDs; no reuse of December or clearing accounts. No branch 2.
Only after approval, populate the NULL review parameters in
zero-payment-trigger-staging-reviewed.sql and execute on the isolated staging DB.
Record its output hash; set CUT_CLUB_STAGING_ZERO_TRIGGER_SHA256 to that reviewed
post-patch hash and CUT_CLUB_STAGING_ZERO_PAYMENT_METHOD_ID to the returned ID.
Do not enable flags until rollback-only acceptance on the actual database passes.
If any subsequent trigger edit changes the fingerprint, checkout fails closed.
Never automatically refresh the fingerprint.

CI tests the same patch on a disposable representative trigger, not actual live SQL.
Required next: actual authenticated POS quote/create/replay/reverse smoke,
ordinary sale + December regression, check every ledger and treasury registry,
payment/edit entrypoint review, browser tests. Commission policy is not assumed.
Production requires a separate approved release, restore and offsite recovery proof.

## Non-interactive staging preflight (existing private tunnel)

The operator wrapper uses the same reviewed SQL report; it does not use the
app's fallback database config or load .env files. It accepts only the existing
loopback staging tunnel (127.0.0.1:14330) and the existing injected
DRVO_STAGING_DB_PASSWORD. The runner must already be authorized and isolated.
No manual SQL login or password on the command line:

```bash
CUT_CLUB_STAGING_READINESS=true node scripts/cut-club/staging-readiness.cjs
```

Exit 0 = metadata ready for review, not permission to write or deploy.
Exit 2 = missing prerequisites or blocked metadata; exit 1 = report failed.
Pre-patch missing method/marker is an expected blocker, never auto-patched.
The wrapper emits only the report's non-customer metadata and named blockers.
It never invokes a migration, opens a public tunnel, or changes feature flags.
The existing CI tests execute the underlying report against disposable SQL,
not the private staging tunnel. Production remains outside this procedure.
