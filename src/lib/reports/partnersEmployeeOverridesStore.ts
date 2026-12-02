import 'server-only';

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { loadSqlPartnersOverrides, saveSqlPartnersOverrides } from '@/lib/reports/partnersEmployeeOverridesSql';
import { getBranchByCode } from '@/lib/branch/repository';
import {
  DEFAULT_PARTNERS_EMPLOYEE_OVERRIDES,
  parsePartnersOverridesFile,
  normalizeFieldAdjust,
  resolveOverridesForBranch,
  serializePartnersOverridesFile,
  upsertBranchMonthOverrides,
  type EmployeeMonthlyOverride,
  type PartnersOverridesFile,
  type PartnersOverridesMap,
} from '@/lib/reports/partnersEmployeeOverrides';

const PRODUCTION_CHECKOUT = '/home/casher/app';
const PRODUCTION_FILE = '/home/casher/.local/state/casher/partners-employee-overrides.json';

function storageLocation() {
  const configured = process.env.CASHER_PARTNERS_OVERRIDES_FILE;
  const deployed = process.cwd() === PRODUCTION_CHECKOUT;
  if (deployed && configured && path.resolve(configured) !== PRODUCTION_FILE) {
    throw new Error('Production partner overrides must use the protected state path');
  }
  const file = configured || (deployed ? PRODUCTION_FILE : path.join(process.cwd(), 'data', 'partners-employee-overrides.json'));
  return { file, required: Boolean(configured || deployed) };
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function validateStoredMap(raw: unknown): void {
  if (!isRecord(raw)) throw new Error('Invalid partners overrides month map');
  for (const [month, rows] of Object.entries(raw)) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !isRecord(rows)) {
      throw new Error('Invalid partners overrides month');
    }
    for (const [employee, row] of Object.entries(rows)) {
      if (!/^[1-9]\d*$/.test(employee) || !Number.isSafeInteger(Number(employee)) || !isRecord(row)) {
        throw new Error('Invalid partners overrides employee');
      }
      for (const [field, value] of Object.entries(row)) {
        if (field === 'note' && typeof value === 'string') continue;
        if (field === 'paidSalaryOrAdvance' && typeof value === 'number' && Number.isFinite(value)) continue;
        if (['actualRevenue', 'salaryAndTarget', 'advanceExcess'].includes(field)) {
          if (typeof value === 'number' && Number.isFinite(value)) continue;
          if (isRecord(value) && typeof value.value === 'number' && normalizeFieldAdjust(value)) continue;
        }
        throw new Error('Invalid partners overrides stored field');
      }
    }
  }
}

export async function readOverridesFile(file: string, required: boolean): Promise<PartnersOverridesFile> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf-8');
  } catch (error) {
    // Production must never silently replace missing financial state with defaults.
    if (required || !isMissing(error)) throw error;
    return { version: 2, branches: {}, legacy: DEFAULT_PARTNERS_EMPLOYEE_OVERRIDES };
  }
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid partners overrides storage');
  }
  if ('version' in parsed) {
    if (parsed.version !== 2) throw new Error('Unsupported partners overrides storage version');
    const versioned = parsed as { branches?: unknown; legacy?: unknown };
    if (!versioned.branches || typeof versioned.branches !== 'object' || Array.isArray(versioned.branches)) {
      throw new Error('Invalid partners overrides branch storage');
    }
    if (versioned.legacy !== undefined && (!versioned.legacy || typeof versioned.legacy !== 'object' || Array.isArray(versioned.legacy))) {
      throw new Error('Invalid partners overrides legacy storage');
    }
  }
  if ('version' in parsed) {
    const versioned = parsed as { branches: Record<string, unknown>; legacy?: unknown };
    for (const [branch, map] of Object.entries(versioned.branches)) {
      if (!/^[1-9]\d*$/.test(branch) || !Number.isSafeInteger(Number(branch))) throw new Error('Invalid partners overrides branch ID');
      validateStoredMap(map);
    }
    if (versioned.legacy !== undefined) validateStoredMap(versioned.legacy);
  } else {
    validateStoredMap(parsed);
  }
  return parsePartnersOverridesFile(parsed);
}

async function writeOverridesFile(file: string, value: PartnersOverridesFile): Promise<void> {
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(serializePartnersOverridesFile(value), null, 2) + '\n', 'utf-8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
    const directory = await open(path.dirname(file), 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } finally {
    await rm(temp, { force: true });
  }
}

export class PartnersOverridesConflictError extends Error {
  constructor() {
    super('التعديلات اتغيرت من جلسة أخرى — حدّث الصفحة قبل إعادة الحفظ');
    this.name = 'PartnersOverridesConflictError';
  }
}

export function partnersOverridesRevision(overrides: PartnersOverridesMap, monthKey: string): string {
  return createHash('sha256').update(JSON.stringify(overrides[monthKey] ?? {})).digest('hex');
}

function usesSqlStorage(): boolean {
  // The deployed application has exactly one authority after cutover. A missing
  // SQL marker or unavailable database is an error, not a fallback to files.
  return process.cwd() === PRODUCTION_CHECKOUT || process.env.CASHER_PARTNERS_SQL === '1';
}

export async function loadPartnersEmployeeOverrides(): Promise<PartnersOverridesMap> {
  if (usesSqlStorage()) {
    const branch = await getBranchByCode('GLEEM');
    if (!branch) throw new Error('Legacy partner branch not found');
    return loadSqlPartnersOverrides(branch.branchId);
  }
  const { file, required } = storageLocation();
  return (await readOverridesFile(file, required)).legacy;
}

export async function loadPartnersEmployeeOverridesForBranch(
  branchId: number,
  branchCode: string
): Promise<PartnersOverridesMap> {
  if (usesSqlStorage()) return loadSqlPartnersOverrides(branchId);
  const { file, required } = storageLocation();
  return resolveOverridesForBranch(await readOverridesFile(file, required), branchId, branchCode);
}

export async function savePartnersEmployeeOverridesForMonth(
  monthKey: string,
  monthOverrides: Record<number, EmployeeMonthlyOverride>,
  branchId: number,
  branchCode: string,
  expectedRevision: string,
  actorUserId?: number
): Promise<PartnersOverridesMap> {
  if (usesSqlStorage()) {
    const result = await saveSqlPartnersOverrides(branchId, monthKey, monthOverrides, expectedRevision, actorUserId);
    if (!result) throw new PartnersOverridesConflictError();
    return result;
  }
  const { file, required } = storageLocation();
  if (!required) await mkdir(path.dirname(file), { recursive: true });
  // A filesystem lock protects read-modify-write across Node workers. Never
  // steal a lock automatically: a crash must fail closed, not lose financial edits.
  const lock = file + '.lock';
  const deadline = Date.now() + 5000;
  while (true) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('حفظ التعديلات مشغول — حاول مرة أخرى');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  try {
    const current = await readOverridesFile(file, required);
    const scoped = resolveOverridesForBranch(current, branchId, branchCode);
    if (partnersOverridesRevision(scoped, monthKey) !== expectedRevision) {
      throw new PartnersOverridesConflictError();
    }
    const next = upsertBranchMonthOverrides(current, branchId, branchCode, monthKey, monthOverrides);
    // Confirm the durable read-back while the same lock is still held.
    const expected = parsePartnersOverridesFile(serializePartnersOverridesFile(next));
    await writeOverridesFile(file, next);
    const persisted = await readOverridesFile(file, true);
    if (JSON.stringify(persisted) !== JSON.stringify(expected)) {
      throw new Error('Partner financial state read-back mismatch');
    }
    return resolveOverridesForBranch(persisted, branchId, branchCode);
  } finally {
    await rmdir(lock);
  }
}

export function getOverridesForMonth(
  overrides: PartnersOverridesMap,
  monthKey: string
): Record<number, EmployeeMonthlyOverride> {
  return overrides[monthKey] ?? {};
}
