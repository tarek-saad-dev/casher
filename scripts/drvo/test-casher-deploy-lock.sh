#!/usr/bin/env bash
set -euo pipefail
# Disposable hosted fixture only; never opens the production path.
script=deploy/deploy-casher
fixture="$(mktemp -d)"
trap 'sudo rm -rf -- "$fixture"' EXIT
chmod 0755 "$fixture"
sed -n '/^# BEGIN CASHER CONFIG LOCK$/,/^# END CASHER CONFIG LOCK$/p' "$script" > "$fixture/functions"
grep -q '^casher_open_config_lock()' "$fixture/functions"
bash -n "$script"
gid="$(id -g)"
dir="$fixture/lock"
sudo bash -euo pipefail -c 'source "$1"; casher_prepare_config_lock "$2" "$3"' _ "$fixture/functions" "$dir" "$gid"
[[ "$(stat -c "%u:%g:%a:%h" "$dir/operation.lock")" == "0:$gid:640:1" ]]
[[ "$(stat -c "%u:%g:%a" "$dir")" == "0:$gid:750" ]]
[[ ! -w "$dir" && ! -w "$dir/operation.lock" ]]
inode="$(stat -c '%d:%i' "$dir/operation.lock")"
# Same actual inode for root and an existing unprivileged group reader.
coproc LOCK_HOLDER { bash -euo pipefail -c 'source "$1"; casher_open_config_lock "$2" "$3" 2; echo LOCKED; read -r _' _ "$fixture/functions" "$dir" "$gid"; }
holder_pid="$LOCK_HOLDER_PID"
read -r ready <&"${LOCK_HOLDER[0]}"
[[ "$ready" == LOCKED ]]
if sudo bash -euo pipefail -c 'source "$1"; casher_open_config_lock "$2" "$3" 1' _ "$fixture/functions" "$dir" "$gid"; then
  echo "ERROR: concurrent lock unexpectedly succeeded" >&2; exit 1
fi
echo release >&"${LOCK_HOLDER[1]}"
wait "$holder_pid"
sudo bash -euo pipefail -c 'source "$1"; casher_prepare_config_lock "$2" "$3"; casher_open_config_lock "$2" "$3" 2' _ "$fixture/functions" "$dir" "$gid"
[[ "$(stat -c '%d:%i' "$dir/operation.lock")" == "$inode" ]]
# Non-zero exit closes its descriptor; later acquisition succeeds.
if bash -euo pipefail -c 'source "$1"; casher_open_config_lock "$2" "$3" 2; exit 7' _ "$fixture/functions" "$dir" "$gid"; then exit 1; fi
bash -euo pipefail -c 'source "$1"; casher_open_config_lock "$2" "$3" 2' _ "$fixture/functions" "$dir" "$gid"
coproc TERM_HOLDER { exec bash -euo pipefail -c 'source "$1"; casher_open_config_lock "$2" "$3" 2; echo LOCKED; read -r _' _ "$fixture/functions" "$dir" "$gid"; }
term_pid="$TERM_HOLDER_PID"
read -r ready <&"${TERM_HOLDER[0]}"
[[ "$ready" == LOCKED ]]
kill -TERM "$term_pid"
term_status=0
wait "$term_pid" || term_status=$?
[[ "$term_status" == 143 ]]
bash -euo pipefail -c 'source "$1"; casher_open_config_lock "$2" "$3" 2' _ "$fixture/functions" "$dir" "$gid"
# Wrong inode shape, hardlinks, symlinks, wrong mode and missing paths fail closed.
reject() { if bash -euo pipefail -c 'source "$1"; casher_open_config_lock "$2" "$3" 1' _ "$fixture/functions" "$1" "$gid"; then echo "invalid lock accepted" >&2; exit 1; fi; }
reject "$fixture/missing"
sudo ln "$dir/operation.lock" "$dir/alias"
reject "$dir"
sudo rm -- "$dir/alias"
sudo chmod 0660 "$dir/operation.lock"
reject "$dir"
sudo chmod 0640 "$dir/operation.lock"
sudo mv "$dir/operation.lock" "$dir/original"
sudo ln -s "$dir/original" "$dir/operation.lock"
reject "$dir"
sudo rm "$dir/operation.lock"
sudo mv "$dir/original" "$dir/operation.lock"
[[ "$(stat -c '%d:%i' "$dir/operation.lock")" == "$inode" ]]
# Critical ordering including delegated script and final wrapper install.
python3 - <<'PY'
from pathlib import Path
s=Path('deploy/deploy-casher').read_text()
p=s.index('if ! casher_acquire_config_deploy_lock; then')
assert s.index('exec bash "$REPO_DEPLOY_SCRIPT" "$@"') < p
for op in ['cd "$APP_DIR"\ncheck_deploy_disk_budget', 'ensure_casher_git_write_access\n', 'install -m 755 "$REPO_DEPLOY_SCRIPT"', 'git reset --hard', 'npm run build', 'node scripts/ensure-phase1b-secrets.cjs', 'systemctl restart casher', 'Local health: OK']:
    assert s.index(op,p) > p, op
assert 'exec {CASHER_CONFIG_LOCK_FD}<' in s
assert 'flock -x -w "$wait_seconds" "$CASHER_CONFIG_LOCK_FD"' in s
PY
echo "Canonical deployment lock fixture passed"

# Exercise the literal steady-state SSH gate in an ordinary POSIX shell,
# using only disposable fixture paths and the runner's existing group.
gate="$(python3 - <<'PY'
from pathlib import Path
s=Path('.github/workflows/deploy-vps.yml').read_text()
lines=s.split('CASHER_REMOTE_LOCK: >-\n',1)[1].split('\n\n',1)[0].splitlines()
assert all(x.startswith('        ') for x in lines)
gate=' '.join(x.strip() for x in lines)
assert 'exec 9<"$f";' in gate
assert 'flock -x -w 180 9;' in gate
assert 'sudo' not in gate and 'chmod' not in gate and 'rm ' not in gate
assert s.count('--rsync-path="$CASHER_REMOTE_LOCK exec rsync"') == 2
for op in ['mkdir -p /home/casher/app/.deploy','rm -f /home/casher/app/.deploy/ci-sync-sha','if [ -d /home/casher/app/.git ]; then','exec 9<&-; sudo /usr/local/sbin/deploy-casher','sudo systemctl restart messaging-worker.service']:
    assert '$CASHER_REMOTE_LOCK '+op in s, op
assert s.index('Verify installed lock under existing deploy identity') < s.index('Sync application to VPS')
assert s.index('Deploy to VPS') < s.index('Prove installed lock under existing deploy identity after canonical deploy') < s.index('Restart messaging workers')
for exclusion in ["--exclude '.env'", "--exclude '.env.local'", "--exclude '.env.production'", "--exclude '.env.production.local'", "--exclude '/data/partners-employee-overrides.json'"]:
    assert exclusion in s
assert '--delete' not in s and 'scp ' not in s
print(gate)
PY
)"
fixture_gate="${gate//\/var\/lib\/drvo-casher-config/$dir}"
fixture_gate="${fixture_gate//'g=$(getent group casher | cut -d: -f3)'/'g=$(id -g)'}"
fixture_gate="${fixture_gate//'flock -x -w 180 9'/'flock -x -w 1 9'}"
sh -c "$fixture_gate echo remote-lock-ok"
coproc REMOTE_HOLDER { exec sh -c "$fixture_gate exec sh -c 'echo LOCKED; read -r _'"; }
remote_pid="$REMOTE_HOLDER_PID"
read -r ready <&"${REMOTE_HOLDER[0]}"
[[ "$ready" == LOCKED ]]
if sudo bash -euo pipefail -c 'source "$1"; casher_open_config_lock "$2" "$3" 1' _ "$fixture/functions" "$dir" "$gid"; then exit 1; fi
echo release >&"${REMOTE_HOLDER[1]}"
wait "$remote_pid"
# Missing lock cannot reach a mutation, including a fallback command.
missing_gate="${fixture_gate//$dir/$fixture/missing}"
if sh -c "$missing_gate touch '$fixture/MUST_NOT_EXIST'"; then exit 1; fi
[[ ! -e "$fixture/MUST_NOT_EXIST" ]]
echo "Steady-state remote lock fixture passed"
