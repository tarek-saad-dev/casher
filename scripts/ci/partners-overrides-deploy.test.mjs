import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const deploy=readFileSync('deploy/deploy-casher','utf8');
const workflow=readFileSync('.github/workflows/deploy-vps.yml','utf8');
test('SQL deployment verifies cutover before build and restart; does not reimport',()=>{
 assert.ok(workflow.includes("--exclude '/data/partners-employee-overrides.json'"));
 assert.ok(deploy.includes('PARTNER_SQL_PREFLIGHT="--verify-cutover"'));
 assert.ok(deploy.includes('PARTNER_SQL_PREFLIGHT="--ready"'));
 assert.ok(deploy.indexOf('npx tsx scripts/drvo/partners-overrides-cutover.ts')<deploy.indexOf('npm run build'));
 assert.ok(!deploy.includes('PARTNERS_STATE_INIT'));
});
