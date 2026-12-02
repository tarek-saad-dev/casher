import 'server-only';

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_PARTNERS_EMPLOYEE_OVERRIDES,
  parsePartnersOverridesFile,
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
  const file = configured || (deployed ? PRODUCTION_FILE : path.join(process.cwd(), 'data', 'partners-employee-overrides.json'));
  return { file, required: Boolean(configured || deployed) };
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

async function readOverridesFile(file: string, required: boolean): Promise<PartnersOverridesFile> {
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

export async function loadPartnersEmployeeOverrides(): Promise<PartnersOverridesMap> {
  const { file, required } = storageLocation();
  return (await readOverridesFile(file, required)).legacy;
}

export async function loadPartnersEmployeeOverridesForBranch(
  branchId: number,
  branchCode: string
): Promise<PartnersOverridesMap> {
  const { file, required } = storageLocation();
  return resolveOverridesForBranch(await readOverridesFile(file, required), branchId, branchCode);
}

export async function savePartnersEmployeeOverridesForMonth(
  monthKey: string,
  monthOverrides: Record<number, EmployeeMonthlyOverride>,
  branchId: number,
  branchCode: string,
  expectedRevision: string
): Promise<PartnersOverridesMap> {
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
    await writeOverridesFile(file, next);
    return resolveOverridesForBranch(next, branchId, branchCode);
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
