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
import { applyFieldAdjust, summarizeStoredPartnerOverridePeriods } from '@/lib/reports/partnersEmployeeOverrides';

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

  it('keeps other months and rules untouched across repeated saves', async () => {
    await savePartnersEmployeeOverridesForMonth('2026-10', { 22: { salaryAndTarget: 5000 } }, 1, 'GLEEM', partnersOverridesRevision({}, '2026-10'));
    await savePartnersEmployeeOverridesForMonth(month, { 22: { salaryAndTarget: { mode: 'subtract_amt', value: 1000 } } }, 1, 'GLEEM', partnersOverridesRevision({}, month));
    const all = await loadPartnersEmployeeOverridesForBranch(1, 'GLEEM');
    expect(applyFieldAdjust(9000, all['2026-10'][22].salaryAndTarget).value).toBe(5000);
    expect(applyFieldAdjust(9000, all[month][22].salaryAndTarget).value).toBe(8000);
    await savePartnersEmployeeOverridesForMonth(month, {}, 1, 'GLEEM', partnersOverridesRevision(all, month));
    const after = await loadPartnersEmployeeOverridesForBranch(1, 'GLEEM');
    expect(after[month]).toBeUndefined();
    expect(after['2026-10'][22].salaryAndTarget).toEqual({ mode: 'static', value: 5000 });
  });

  it('inventories only Camp branch periods and excludes other branch and legacy rows without changing state', async () => {
    const original = JSON.stringify({ version: 2,
      branches: {
        1: { '2024-01': { 201: { actualRevenue: { mode: 'subtract_pct', value: 10 } } }, '2026-03': { 202: { salaryAndTarget: 800 } } },
        3: { '2026-03': { 11: { actualRevenue: 0, note: 'hidden1' }, 12: { note: 'hidden2' }, 13: { paidSalaryOrAdvance: 0 } },
          '2027-05': { 14: { advanceExcess: { mode: 'static', value: 0 } } } },
      },
      legacy: { '2024-02': { 301: { actualRevenue: 999 } }, '2026-03': { 302: { note: 'hidden3' } } },
    });
    await writeFile(file, original);
    const scoped = await loadPartnersEmployeeOverridesForBranch(3, 'CAMP_CAESAR');
    expect(summarizeStoredPartnerOverridePeriods(scoped)).toEqual([
      { monthKey: '2026-03', numericOverrideCount: 2, noteOnlyCount: 1, storedTenPercentRevenueCount: 0 },
      { monthKey: '2027-05', numericOverrideCount: 1, noteOnlyCount: 0, storedTenPercentRevenueCount: 0 },
    ]);
    const gleem = await loadPartnersEmployeeOverridesForBranch(1, 'GLEEM');
    expect(summarizeStoredPartnerOverridePeriods(gleem)).toEqual([
      { monthKey: '2024-01', numericOverrideCount: 1, noteOnlyCount: 0, storedTenPercentRevenueCount: 1 },
      { monthKey: '2024-02', numericOverrideCount: 1, noteOnlyCount: 0, storedTenPercentRevenueCount: 0 },
      { monthKey: '2026-03', numericOverrideCount: 1, noteOnlyCount: 0, storedTenPercentRevenueCount: 0 },
    ]);
    expect(await readFile(file, 'utf8')).toBe(original);
  });

  it('fails closed on valid JSON with a damaged nested financial value', async () => {
    const damaged = JSON.stringify({ version: 2, branches: { 1: { [month]: { 22: { salaryAndTarget: { mode: 'static', value: null } } } } } });
    await writeFile(file, damaged);
    await expect(loadPartnersEmployeeOverridesForBranch(1, 'GLEEM')).rejects.toThrow();
    await expect(savePartnersEmployeeOverridesForMonth(month, {}, 1, 'GLEEM', partnersOverridesRevision({}, month))).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe(damaged);
  });

  it('does not reset missing or corrupt production-like state to default amounts', async () => {
    await rm(file);
    await expect(loadPartnersEmployeeOverridesForBranch(1, 'GLEEM')).rejects.toThrow();
    await writeFile(file, '{broken');
    await expect(loadPartnersEmployeeOverridesForBranch(1, 'GLEEM')).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('{broken');
  });
});
