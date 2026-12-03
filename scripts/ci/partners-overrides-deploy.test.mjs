import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const deploy = readFileSync('deploy/deploy-casher', 'utf8');
const workflow = readFileSync('.github/workflows/deploy-vps.yml', 'utf8');
const start = deploy.indexOf('# Financial overrides are production data');
const end = deploy.indexOf('if should_skip_git_sync; then', start);
assert.ok(start >= 0 && end > start);

test('deployment excludes the legacy financial file and captures state before git reset', () => {
  assert.ok(workflow.includes("--exclude '/data/partners-employee-overrides.json'"));
  assert.ok(start < deploy.indexOf('git reset --hard'));
});

test('first import refuses missing or stale approval, preserves exact bytes and never reimports on later deploy', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'partner-deploy-'));
  try {
    const app = path.join(root, 'app');
    const stateDir = path.join(root, 'state');
    const legacy = path.join(app, 'data', 'partners-employee-overrides.json');
    const state = path.join(stateDir, 'partners-employee-overrides.json');
    const marker = path.join(stateDir, '.partners-first-import-approved');
    mkdirSync(path.dirname(legacy), { recursive: true });
    mkdirSync(stateDir);
    const initial = JSON.stringify({ version: 2, branches: { 1: { '2026-11': { 22: { salaryAndTarget: 6000 } } } } });
    writeFileSync(legacy, initial);
    const segment = deploy.slice(start, end).replaceAll('/home/casher/.local/state/casher', stateDir);
    const run = (previous = 'legacy-store') => spawnSync('bash', ['-c',
      'set -euo pipefail\nAPP_DIR="$1"\nPREVIOUS="$2"\nrunuser() { shift 3; if [[ "$1" == git ]]; then printf "%s" "$PREVIOUS"; else "$@"; fi; }\n' + segment,
      '_', app, previous], { encoding: 'utf8' });
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(state), false);
    writeFileSync(marker, '0'.repeat(64));
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(state), false);
    writeFileSync(marker, createHash('sha256').update(initial).digest('hex'));
    const imported = run();
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(readFileSync(state, 'utf8'), initial);
    writeFileSync(legacy, JSON.stringify({ version: 2, branches: {} }));
    const subsequent = run();
    assert.equal(subsequent.status, 0, subsequent.stderr);
    assert.equal(readFileSync(state, 'utf8'), initial);
    rmSync(state);
    assert.notEqual(run('/home/casher/.local/state/casher/partners-employee-overrides.json').status, 0);
    assert.equal(existsSync(state), false);
    symlinkSync(legacy, state);
    assert.notEqual(run().status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
