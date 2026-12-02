import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
vi.mock('server-only', () => ({}));
import {
  loadPartnersEmployeeOverridesForBranch,
  partnersOverridesRevision,
  PartnersOverridesConflictError,
  savePartnersEmployeeOverridesForMonth,
} from '@/lib/reports/partnersEmployeeOverridesStore';
import { applyFieldAdjust } from '@/lib/reports/partnersEmployeeOverrides';

let dir: string;
let file: string;
const month = '2026-11';

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'partner-state-test-'));
  file = path.join(dir, 'state.json');
  await writeFile(file, JSON.stringify({ version: 2, branches: {}, legacy: {} }));
  vi.stubEnv('CASHER_PARTNERS_OVERRIDES_FILE', file);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('durable partner financial adjustments', () => {
  it('keeps fixed values through reloading and changes to live amounts, including zero', async () => {
    const revision = partnersOverridesRevision({}, month);
    await savePartnersEmployeeOverridesForMonth(month, {
      22: { salaryAndTarget: { mode: 'static', value: 6000 }, advanceExcess: { mode: 'static', value: 0 } },
    }, 1, 'GLEEM', revision);
    const reloaded = await loadPartnersEmployeeOverridesForBranch(1, 'GLEEM');
    expect(applyFieldAdjust(9000, reloaded[month][22].salaryAndTarget).value).toBe(6000);
    expect(applyFieldAdjust(500, reloaded[month][22].advanceExcess).value).toBe(0);
    expect(JSON.parse(await readFile(file, 'utf8')).branches['1'][month]['22'].salaryAndTarget.value).toBe(6000);
  });

  it('serializes separate branches without lost updates and rejects stale same-month saves', async () => {
    const revision = partnersOverridesRevision({}, month);
    await Promise.all([
      savePartnersEmployeeOverridesForMonth(month, { 22: { salaryAndTarget: 6000 } }, 1, 'GLEEM', revision),
      savePartnersEmployeeOverridesForMonth(month, { 22: { salaryAndTarget: 1000 } }, 2, 'CAMP_CAESAR', revision),
    ]);
    expect((await loadPartnersEmployeeOverridesForBranch(1, 'GLEEM'))[month][22].salaryAndTarget).toEqual({ mode: 'static', value: 6000 });
    expect((await loadPartnersEmployeeOverridesForBranch(2, 'CAMP_CAESAR'))[month][22].salaryAndTarget).toEqual({ mode: 'static', value: 1000 });
    await expect(savePartnersEmployeeOverridesForMonth(month, {}, 1, 'GLEEM', revision)).rejects.toBeInstanceOf(PartnersOverridesConflictError);
  });

  it('does not reset missing or corrupt production-like state to default amounts', async () => {
    await rm(file);
    await expect(loadPartnersEmployeeOverridesForBranch(1, 'GLEEM')).rejects.toThrow();
    await writeFile(file, '{broken');
    await expect(loadPartnersEmployeeOverridesForBranch(1, 'GLEEM')).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('{broken');
  });
});
