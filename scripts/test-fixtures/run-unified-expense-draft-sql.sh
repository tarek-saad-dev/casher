#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
[[ "${CI:-}" == true && "${GITHUB_RUN_ID:-}" =~ ^[1-9][0-9]*$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]*$ ]]
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
for f in .env .env.local .env.development .env.development.local .env.production .env.production.local .env.test .env.test.local; do
 test ! -e "$f" && test ! -L "$f"
done
image='mcr.microsoft.com/mssql/server@sha256:45a1a9d13ca5574cf8e0fe4ae73ab77248b66d9c3132ac9658fb6c16dd72a8af'
name="casher-unified-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
fixture_home="$(mktemp -d "${RUNNER_TEMP:-/tmp}/casher-unified.XXXXXXXX")"
cleanup(){ docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf -- "$fixture_home"; }
trap cleanup EXIT
sa="QaA!$(openssl rand -hex 24)"
printf '::add-mask::%s\n' "$sa"
docker pull "$image"
docker run -d --name "$name" --network none -e ACCEPT_EULA=Y -e MSSQL_PID=Developer -e MSSQL_SA_PASSWORD="$sa" "$image" >/dev/null
test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$name")" = none
pid="$(docker inspect -f '{{.State.Pid}}' "$name")"
[[ "$pid" =~ ^[1-9][0-9]*$ ]]
test "$(sudo nsenter -t "$pid" -n ip -o link show | awk -F ': ' '{print $2}')" = lo
test -z "$(sudo nsenter -t "$pid" -n ip route show)"
sqlcmd(){ docker exec -i "$name" /opt/mssql-tools18/bin/sqlcmd -S 127.0.0.1,1433 -U sa -P "$sa" -C -b -f 65001 "$@"; }
ready=0
for attempt in $(seq 1 60); do
 if sqlcmd -l 2 -Q 'SELECT 1' >/dev/null 2>&1; then ready=1; break; fi
 sleep 2
done
test "$ready" -eq 1
sqlcmd -d master -Q 'CREATE DATABASE CasherUnifiedExpenseDraftSmoke'
sqlcmd -d CasherUnifiedExpenseDraftSmoke -Q 'CREATE TABLE dbo.CasherFixtureMarker(ID int PRIMARY KEY); INSERT dbo.CasherFixtureMarker VALUES(972);'
sqlcmd -d CasherUnifiedExpenseDraftSmoke < docs/finance/unified-employee-expense-evidence-draft.sql
sqlcmd -d master -Q 'CREATE DATABASE CasherUnifiedSettlementSmoke'
sqlcmd -d CasherUnifiedSettlementSmoke -Q 'CREATE TABLE dbo.CasherFixtureMarker(ID int PRIMARY KEY); INSERT dbo.CasherFixtureMarker VALUES(972);'
sqlcmd -d CasherUnifiedSettlementSmoke < docs/finance/unified-employee-expense-evidence-draft.sql
sudo nsenter -t "$pid" -n -- setpriv --reuid "$(id -u)" --regid "$(id -g)" --init-groups env -i \
 PATH="$PATH" HOME="$fixture_home" TMPDIR="$fixture_home" CI=true CASHER_UNIFIED_EXPENSE_DRAFT_FIXTURE=1 CASHER_UNIFIED_EXPENSE_NETWORK_NONE=1 CASHER_UNIFIED_EXPENSE_DRAFT_PASSWORD="$sa" \
 node node_modules/vitest/vitest.mjs run src/lib/reports/__tests__/unifiedEmployeeExpenseSqlDraftRealSql.test.ts src/lib/reports/__tests__/unifiedEmployeeProductBridgeDraft.test.ts src/lib/reports/__tests__/unifiedEmployeePartnerCostCenterDraft.test.ts src/lib/reports/__tests__/unifiedEmployeeCarryoverDraft.test.ts src/lib/reports/__tests__/unifiedEmployeeExpenseAllocation.test.ts src/lib/reports/__tests__/unifiedEmployeeCrossBranchSettlementRealSql.test.ts src/lib/reports/__tests__/unifiedEmployeeInitialCreditDebtDraft.test.ts src/lib/reports/__tests__/unifiedPartnerProjectionMapperDraft.test.ts src/lib/reports/__tests__/unifiedPartnerActualMapperDraft.test.ts
