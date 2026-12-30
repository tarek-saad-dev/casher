#!/usr/bin/env bash
# Run a single synthetic accounting fixture. No production credentials or network
# routes are inherited by the test process. Use a fresh SQL container per job.
set -Eeuo pipefail
umask 077
[[ "${CI:-}" == true ]] || { echo "This acceptance runner is for disposable CI only"; exit 2; }
scenario="${1:-}"
case "$scenario" in
  signed-ownership-race|signed-unified|signed-payroll|signed-repayment|signed-invoice-targets|signed-product-lifecycle|signed-funding-tip|signed-close|signed-physical-shift-close|signed-invoice-cents|signed-report|signed-month|sql-settlement|sql-store-income|sql-income-receipt|sql-funding-opening|sql-product-reader|sql-product-ledger|sql-noncash-deduction|sql-accounting-bundle|unit-report-ui) ;;
  *) echo "Unknown accounting fixture"; exit 2 ;;
esac
for f in .env .env.local .env.development .env.development.local .env.production .env.production.local .env.test .env.test.local; do
  [[ ! -e "$f" && ! -L "$f" ]] || { echo "Refusing workspace with environment data: $f"; exit 3; }
done
[[ "${GITHUB_RUN_ID:-}" =~ ^[1-9][0-9]*$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]*$ ]] || { echo "Disposable GitHub run identity required"; exit 4; }
image='mcr.microsoft.com/mssql/server@sha256:45a1a9d13ca5574cf8e0fe4ae73ab77248b66d9c3132ac9658fb6c16dd72a8af'
name="casher-acceptance-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$scenario"
fixture_home="$(mktemp -d "${RUNNER_TEMP:-/tmp}/casher-qa-home.XXXXXXXX")"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf -- "$fixture_home"
}
trap cleanup EXIT
# Fixture passwords are freshly generated, masked and never sourced from secrets.
sa="QaA!$(openssl rand -hex 24)"
agent="QaAgent!$(openssl rand -hex 24)"
printf '::add-mask::%s\n::add-mask::%s\n' "$sa" "$agent"
# The older fixture guards require a non-standard SQL port. Configure that port
# inside the isolated network namespace, never publish a host port.
port=1433
case "$scenario" in sql-product-ledger|sql-noncash-deduction|sql-accounting-bundle) port=21433;; esac
docker pull "$image"
docker run -d --name "$name" --network none -e ACCEPT_EULA=Y -e MSSQL_PID=Developer \
  -e MSSQL_SA_PASSWORD="$sa" -e MSSQL_TCP_PORT="$port" "$image" >/dev/null
test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$name")" = none
pid="$(docker inspect -f '{{.State.Pid}}' "$name")"
[[ "$pid" =~ ^[1-9][0-9]*$ ]]
test "$(sudo nsenter -t "$pid" -n ip -o link show | awk -F ': ' '{print $2}')" = lo
test -z "$(sudo nsenter -t "$pid" -n ip route show)"
sqlcmd() {
  docker exec -i "$name" /opt/mssql-tools18/bin/sqlcmd -S "127.0.0.1,$port" -U sa -P "$sa" -C -b -f 65001 "$@"
}
ready=0
for attempt in $(seq 1 60); do
  if sqlcmd -l 2 -Q 'SELECT 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
test "$ready" -eq 1
# Run as the unprivileged checkout owner with only a new temporary HOME and
# explicit synthetic fixture variables; no ambient secrets, tokens or DB settings.
run_isolated() {
  sudo nsenter -t "$pid" -n -- setpriv --reuid "$(id -u)" --regid "$(id -g)" --init-groups env -i \
    PATH="$PATH" HOME="$fixture_home" TMPDIR="$fixture_home" CI=true "$@"
}
run_signed() {
  run_isolated CASHER_SIGNED_NETWORK_NONE=1 CASHER_PAYROLL_NETWORK_NONE=1 \
    CUT_CLUB_CLAIM_EPHEMERAL_SQL=1 CUT_CLUB_CLAIM_EPHEMERAL_HOST=127.0.0.1 \
    CUT_CLUB_CLAIM_EPHEMERAL_SA_PASSWORD="$sa" CUT_CLUB_CLAIM_EPHEMERAL_AGENT_PASSWORD="$agent" "$@"
}
db_create() {
  # All arguments below are fixed allow-listed fixture identifiers, not inputs.
  sqlcmd -d master -Q "CREATE DATABASE $1"
}
marker() {
  sqlcmd -d "$1" -Q "CREATE TABLE dbo.$2(ID int PRIMARY KEY); INSERT dbo.$2 VALUES($3);"
}
require_files() {
  for file in "$@"; do
    [[ -f "$file" ]] || { echo "Required accounting fixture missing: $file"; exit 5; }
  done
}
case "$scenario" in
  signed-*)
    case "$scenario" in
      signed-ownership-race) script=scripts/test-fixtures/casher-full-month-http.cjs; args=(ownership-race);;
      signed-unified) script=scripts/test-fixtures/casher-full-month-http.cjs; args=(unified);;
      signed-payroll) script=scripts/test-fixtures/casher-signed-payroll-http.cjs; args=();;
      signed-repayment) script=scripts/test-fixtures/treasury-accounting-signed-repayment.cjs; args=();;
      signed-invoice-targets) script=scripts/test-fixtures/casher-signed-accounting-http.cjs; args=();;
      signed-product-lifecycle) script=scripts/test-fixtures/casher-product-scope-lifecycle-http.cjs; args=();;
      signed-funding-tip) script=scripts/test-fixtures/employee-cash-signed-retry.cjs; args=();;
      signed-close) script=scripts/test-fixtures/casher-close-recon-http.cjs; args=(recon);;
      signed-physical-shift-close) script=scripts/test-fixtures/casher-physical-shift-close-http.cjs; args=();;
      signed-invoice-cents) script=scripts/test-fixtures/casher-signed-invoice-allocation-cents.cjs; args=();;
      signed-report) script=scripts/test-fixtures/casher-signed-report-reconciliation.cjs; args=();;
      signed-month) script=scripts/test-fixtures/casher-full-month-http.cjs; args=(month);
        require_files scripts/test-fixtures/casher-month-qa-clock.cjs
        node --check scripts/test-fixtures/casher-month-qa-clock.cjs;;
    esac
    require_files "$script" scripts/cut-club/ci/seed-claim-financial-ephemeral.cjs db/drvo-migrations/055-employee-expense-policy/schema.sql
    node --check "$script"
    run_signed node scripts/cut-club/ci/seed-claim-financial-ephemeral.cjs
    # Production now requires the employee expense policy schema. Reuse its exact
    # committed additive DDL in this disposable, network-none fixture only.
    sqlcmd -d last132_agent < db/drvo-migrations/055-employee-expense-policy/schema.sql
    if [[ "$scenario" == signed-unified ]]; then
      # Flip the hard-OFF gate only in this network-none ephemeral checkout;
      # source committed to Git and every deployed build remains false.
      run_isolated node -e 'const fs=require("node:fs"),p="src/lib/reports/unifiedEmployeeExpenseDraftPolicy.ts",s=fs.readFileSync(p,"utf8"),x="UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE:boolean=false";if(s.split(x).length!==2)throw Error("Expected exact disabled gate");fs.writeFileSync(p,s.replace(x,"UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE:boolean=true"));'
    fi
    run_signed node "$script" "${args[@]}"
    ;;
  sql-settlement)
    db_create CasherEmployeeSettlementSmoke
    require_files src/lib/__tests__/employeeInterBranchSettlementRealSql.test.ts
    run_isolated EMP_SETTLEMENT_DISPOSABLE=1 EMP_SETTLEMENT_DISPOSABLE_PASSWORD="$sa" \
      node node_modules/vitest/vitest.mjs run src/lib/__tests__/employeeInterBranchSettlementRealSql.test.ts
    ;;
  sql-store-income)
    db_create CasherStoreIncomeTenantSmoke
    marker CasherStoreIncomeTenantSmoke CasherFixtureMarker 838
    require_files src/lib/__tests__/storeIncomeTenantRealSql.test.ts
    run_isolated STORE_INCOME_FIXTURE=1 STORE_INCOME_FIXTURE_PASSWORD="$sa" \
      node node_modules/vitest/vitest.mjs run src/lib/__tests__/storeIncomeTenantRealSql.test.ts
    ;;
  sql-income-receipt)
    db_create CasherIncomeReceiptSmoke
    marker CasherIncomeReceiptSmoke CasherFixtureMarker 839
    require_files src/lib/__tests__/incomeReceiptRealSql.test.ts
    run_isolated INCOME_RECEIPT_FIXTURE=1 INCOME_RECEIPT_PASSWORD="$sa" \
      node node_modules/vitest/vitest.mjs run src/lib/__tests__/incomeReceiptRealSql.test.ts
    ;;
  sql-funding-opening)
    db_create CasherFundingOpeningSmoke
    require_files src/lib/hr/__tests__/employeeFundingOpeningRealSql.test.ts
    run_isolated EMP_FUNDING_DISPOSABLE_PASSWORD="$sa" \
      node node_modules/vitest/vitest.mjs run src/lib/hr/__tests__/employeeFundingOpeningRealSql.test.ts
    ;;
  sql-product-reader)
    db_create CasherProductTargetReadSmoke
    require_files src/lib/hr/__tests__/productTargetLedgerReadRealSql.test.ts
    run_isolated PRODUCT_READER_DISPOSABLE_PASSWORD="$sa" \
      node node_modules/vitest/vitest.mjs run src/lib/hr/__tests__/productTargetLedgerReadRealSql.test.ts
    ;;
  sql-product-ledger)
    db_create CasherProductLedgerSmoke
    marker CasherProductLedgerSmoke CasherRouteFixtureMarker 918
    require_files src/lib/__tests__/productTargetLedgerRealSql.test.ts db/drvo-migrations/055-employee-expense-policy/schema.sql
    sqlcmd -d CasherProductLedgerSmoke < db/drvo-migrations/055-employee-expense-policy/schema.sql
    run_isolated PRODUCT_LEDGER_FIXTURE=1 PRODUCT_LEDGER_FIXTURE_PORT="$port" PRODUCT_LEDGER_FIXTURE_PASSWORD="$sa" \
      node node_modules/vitest/vitest.mjs run src/lib/__tests__/productTargetLedgerRealSql.test.ts
    ;;
  sql-noncash-deduction)
    db_create CasherNoncashDeductionSmoke
    marker CasherNoncashDeductionSmoke CasherRouteFixtureMarker 916
    require_files src/lib/__tests__/noncashDeductionRealSql.test.ts
    run_isolated NONCASH_DEDUCTION_FIXTURE=1 NONCASH_FIXTURE_PORT="$port" NONCASH_FIXTURE_PASSWORD="$sa" \
      node node_modules/vitest/vitest.mjs run src/lib/__tests__/noncashDeductionRealSql.test.ts
    ;;
  sql-accounting-bundle)
    db_create CasherAccountingBundleSmoke
    marker CasherAccountingBundleSmoke CasherAccountingBundleFixtureMarker 818
    require_files src/lib/__tests__/casherAccountingBundleRealSql.test.ts
    run_isolated CASHER_ACCOUNTING_BUNDLE_FIXTURE=1 CASHER_ACCOUNTING_BUNDLE_FIXTURE_PORT="$port" CASHER_ACCOUNTING_BUNDLE_FIXTURE_PASSWORD="$sa" \
      node node_modules/vitest/vitest.mjs run src/lib/__tests__/casherAccountingBundleRealSql.test.ts
    ;;
  unit-report-ui)
    tests=(
      src/lib/__tests__/saasAccountingReportScopeRegression.test.ts
      src/lib/__tests__/consolidatedPartnerCentsRegression.test.ts
      src/lib/__tests__/monthlyCashProfitRegression.test.ts
      src/lib/__tests__/monthlyCashProfitPage.test.tsx
      src/lib/__tests__/monthlyCashProfitPDF.test.ts
      src/lib/__tests__/employeeInvoiceAllocation.test.ts
      src/lib/__tests__/employeeInvoiceAllocationConsumers.test.ts
      src/lib/__tests__/employeeLedgerMonthlySalary.test.ts
      src/components/hr/__tests__/MonthlySalaryPostModal.test.tsx
      src/app/api/admin/hr/employee-ledger/month-carryover/route.test.ts
      src/components/hr/__tests__/EmployeeMonthCarryoverModal.product.test.tsx
      src/lib/hr/__tests__/employeeMonthCarryover.test.ts
      src/lib/__tests__/casherAccountingRegistryGuard.test.ts
      src/lib/__tests__/accountingRecoveryReceipt.test.ts
      src/lib/__tests__/employeeLedgerFunding.test.ts
      src/lib/__tests__/employeeTipService.test.ts
      src/components/hr/__tests__/employeeCashIdempotency.test.tsx
      src/modules/agent-tools/__tests__/agentAssistantWrites.test.ts
      src/lib/__tests__/incomeReceiptForm.test.tsx
      src/components/treasury/__tests__/TreasuryCloseDetails.test.tsx
    )
    require_files "${tests[@]}"
    run_isolated node node_modules/vitest/vitest.mjs run "${tests[@]}"
    ;;
esac
echo "ACCOUNTING_ACCEPTANCE_PASS $scenario $(git rev-parse HEAD)"
