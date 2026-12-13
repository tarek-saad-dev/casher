import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanPalette, newOccurrences, changedUi, inventory, uiPath, exceptionReason } from './palette-guard.mjs';

test('finds literal hue utilities, variant classes, arbitrary and inline colors', () => {
  const source = [
    '<div className="bg-zinc-900 hover:text-rose-300 border-sky-500/30 bg-[#123456] shadow-[0_0_10px_rgba(0,0,0,0.4)]" />',
    '<div style={{ background: "#abc", color: "rgb(1, 2, 3)" }} />',
    '<svg fill="#ffffff" />',
    '<div className="bg-primary text-primary-foreground border-border ring-ring" />',
    '<p>Invoice #5678</p>',
  ].join('\n');
  const result = scanPalette(source);
  for (const key of ['bg-zinc-900','text-rose-300','border-sky-500/30','bg-[#123456]','shadow-[0_0_10px_rgba(0,0,0,0.4)]','#abc','rgb(1,2,3)','#ffffff']) assert.ok(result.has(key), key);
  assert.equal(result.size, 8);
});
test('allows print variants and scrims but detects fixed white/black surfaces', () => {
  const result = scanPalette('print:text-black sm:print:hover:bg-white bg-black/60 bg-black bg-white text-white text-foreground');
  assert.deepEqual([...result.keys()], ['bg-black','bg-white','text-white']);
});
test('counts increases, not formatting, deletion, or same-file movement', () => {
  const before = scanPalette('bg-zinc-900 text-red-500 text-red-500');
  const after = scanPalette('text-red-500\nbg-zinc-900 bg-zinc-900 text-primary');
  assert.deepEqual(newOccurrences(before, after), [{ token: 'bg-zinc-900', added: 1, line: 2 }]);
});
test('scope and intentional exceptions do not cover ordinary admin screens', () => {
  assert.ok(uiPath('src/app/admin/day/page.tsx'));
  assert.ok(uiPath('src/components/admin/Example.jsx'));
  assert.ok(uiPath('src/app/globals.css'));
  assert.ok(!uiPath('src/components/admin/__tests__/Example.test.tsx'));
  assert.ok(!uiPath('src/lib/theme.ts'));
  assert.ok(exceptionReason('src/app/admin/offers/december/page.tsx'));
  assert.ok(exceptionReason('src/components/queue/QueueTicketPrint.tsx'));
  assert.equal(exceptionReason('src/app/admin/day/page.tsx'), null);
  assert.ok(scanPalette('.a { color: #abc; background: rgb(1,2,3); }', {css:true}).has('#abc'));
});
test('real git diff rejects newly introduced occurrences, allows removal and inventories debt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'casher-palette-'));
  const git = (...args) => execFileSync('git', args, {cwd:dir,encoding:'utf8'}).trim();
  const write = (path, value) => { const full = join(dir,path); mkdirSync(dirname(full),{recursive:true}); writeFileSync(full,value); };
  try {
    git('init','-q'); git('config','user.name','CI test'); git('config','user.email','ci@example.invalid');
    write('src/app/admin/a/page.tsx','bg-zinc-900 text-red-500');
    write('src/app/admin/deleted/page.tsx','bg-red-500');
    git('add','.'); git('commit','-qm','base'); const base=git('rev-parse','HEAD');
    write('src/app/admin/a/page.tsx','text-red-500\nbg-zinc-900 bg-blue-500');
    write('src/components/new file.tsx','bg-white');
    write('src/components/queue/QueueTicketPrint.tsx','bg-white text-black');
    write('src/app/globals.css','.a{color:#abc;}');
    unlinkSync(join(dir,'src/app/admin/deleted/page.tsx'));
    git('add','-A'); git('commit','-qm','change');
    const violations=changedUi(base,dir);
    assert.deepEqual(violations.map(v=>[v.path,v.token]),[['src/app/admin/a/page.tsx','bg-blue-500'],['src/components/new file.tsx','bg-white']]);
    const report=inventory(dir);
    assert.equal(report.scanned,4);
    assert.equal(report.findings.filter(f=>f.exception).length,1);
    assert.throws(()=>changedUi('bad',dir));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
