# Gleem typed deduction offset pilot — design only

Do not apply SQL, enable flags or backfill historical rows. This branch is stacked
on #667, which itself remains an unmerged draft. Owner review is required before
pointing any reader or writer to production.

## Why the broad switch is unsafe

The current capture guard requires both the classified-report global switch and
the typed reader flag (deductions POST). The global switch also enables unrelated
employee, expense and shop-revenue classification throughout the app; it is not
a Gleem pilot control. The legacy controlled partners calculation uses invoice-based
shop revenue plus the exact canonical "إيراد آخر للمحل" rollup, so it does not
count a distinct "معادلة" receipt as store income. Do not subtract it a second time,
or rewrite partner overrides. Classified net profit is a different path.

## Smallest safe implementation sequence

1. Create one server-side pilot resolver for active authenticated branch. Match
   tenant code CASHER_BOOT and branch code GLEEM in the same tenant via dbo.Tenant
   and dbo.Location, using the signed legacy branch ID. Require exactly one
   active match; unresolved credentials, multiple results, missing optional tables
   or schema mismatch mean no pilot. Request fields and numeric branch constants
   cannot select a cohort. Keep a dedicated feature switch default off.
2. Land the **reader first**: for that scope only, verify the two typed cash
   legs and current pinned employee debit as #667 does. Show linked incoming
   counterpart as bookkeeping, not additional earned income; keep the same
   physical drawer gross, same payment method and same net. Older human guesses,
   matching amounts, names and legacy candidates never qualify. Existing legacy
   profit must either already exclude the offset (verify with parity fixture) or
   add this precise treatment without enabling the broad classifier. No new
   classification in other branches, all-branch views or partner override paths.
3. Only after confirming every affected profit surface: enable pilot reader
   separately, prove authenticated read of returned capability and healthy schema,
   then wire a small scoped capture guard that depends on that reader. Do not
   remove #667's existing global dependency until this is proven. Mixed-version
   deploys must not allow writes before readers/classification are present.
4. Disable capture for rollback, not the reader/immutability protections for
   already-linked data. Do not drop/rewrite links or deploy an older writer
   that can mutate them. If any known report can't preserve correct results,
   stop after the reader preview and do not start capturing.

## Prepared acceptance matrix (isolated data only)

- Same fixture with both broad classification OFF and ON. Gleem-only typed
  counterpart, unlinked historical offset, real shop income, unrelated tips,
  transfers, ordinary wage and active controlled override. Outside pilot branch
  or same branch code in another tenant: identical legacy bytes/totals.
- For the pilot only, prove exact link evidence and zero payable/drawer/close
  drift, no double subtraction in legacy partners, unrelated P&L unchanged,
  no read of archived data, both draft flags default off, capability never
  inferred from unsigned query params.
- Force absent schema/unhealthy reader: no new capture, no partial rows, existing
  privileged paths keep prior behavior where unlinked. Test two concurrent
  identical commands, mismatching token reuse, and rollback before commit.
  Test disabling capture after one synthetic link while the reader and all
  mutation guards still protect it. Test readonly previews; no schema changes
  on shared staging or production.
