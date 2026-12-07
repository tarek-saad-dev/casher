import { describe, expect, it, vi } from 'vitest';
import type { ConnectionPool, Transaction } from 'mssql';
import { readStaffEpoch, advanceStaffEpochInTransaction } from './staffEpochRepository';
import { MAX_STAFF_EPOCH } from './staffSessionEpoch';

function fake(rows: unknown, error?: Error) {
  const query = vi.fn(async (_sql: string) => {
    if (error) throw error;
    return { recordset: rows };
  });
  const input = vi.fn((_name: string, _value: unknown) => ({ input, query }));
  const request = vi.fn(() => ({ input, query }));
  return { pool: { request } as unknown as ConnectionPool, tx: { request } as unknown as Transaction, query, input, request };
}

describe('proposed SQL staff epoch repository', () => {
  it('uses a single account-keyed query and only accepts a validated DB zero', async () => {
    const f = fake([{ userId: 41, epoch: 0 }]);
    expect(await readStaffEpoch(f.pool, 41)).toEqual({ kind: 'current', userId: 41, epoch: 0 });
    expect(f.input).toHaveBeenCalledWith('userId', 41);
    expect(f.query).toHaveBeenCalledTimes(1);
    expect(f.query.mock.calls[0][0]).toContain('WHERE u.UserID = @userId');
    expect(f.query.mock.calls[0][0]).not.toContain('NOLOCK');
  });
  it('distinguishes missing accounts from database unavailability', async () => {
    expect(await readStaffEpoch(fake([]).pool, 41)).toEqual({ kind: 'account_inactive' });
    expect(await readStaffEpoch(fake([], new Error('DB_UNAVAILABLE')).pool, 41)).toEqual({ kind: 'unavailable' });
    expect(await readStaffEpoch(fake(undefined).pool, 41)).toEqual({ kind: 'unavailable' });
  });
  it('rejects wrong identity, duplicates and malformed results', async () => {
    for (const rows of [
      [{ userId: 42, epoch: 0 }],
      [{ userId: 41, epoch: null }],
      [{ userId: 41, epoch: '0' }],
      [{ userId: 41, epoch: -1 }],
      [{ userId: 41, epoch: MAX_STAFF_EPOCH + 1 }],
      [{ userId: 41, epoch: 0 }, { userId: 41, epoch: 1 }],
    ]) expect(await readStaffEpoch(fake(rows).pool, 41)).toEqual({ kind: 'unavailable' });
    const f = fake([]);
    expect(await readStaffEpoch(f.pool, 0)).toEqual({ kind: 'account_inactive' });
    expect(f.request).not.toHaveBeenCalled();
  });
  it('uses caller-owned transaction, bound parameters and account-first locks', async () => {
    const f = fake([{ kind: 'advanced', epoch: 4 }]);
    expect(await advanceStaffEpochInTransaction(f.tx, 41, 3)).toEqual({ kind: 'advanced', epoch: 4 });
    expect(f.input.mock.calls).toEqual([['userId', 41], ['expectedEpoch', 3]]);
    expect(f.query).toHaveBeenCalledTimes(1);
    const sql = f.query.mock.calls[0][0];
    expect(sql).toContain('@@TRANCOUNT <> 1 OR XACT_STATE() <> 1');
    expect(sql.indexOf('FROM dbo.TblUser WITH (UPDLOCK, HOLDLOCK)')).toBeLessThan(sql.indexOf('FROM dbo.StaffCredentialEpoch WITH (UPDLOCK, HOLDLOCK)'));
    expect(sql).toContain('COALESCE(@currentEpoch, 0) <> @expectedEpoch');
    expect(sql).not.toMatch(/COMMIT\s+TRAN/i);
  });
  it('does not report success on conflict, inactive account or overflow', async () => {
    for (const kind of ['conflict', 'inactive', 'exhausted'] as const) {
      expect(await advanceStaffEpochInTransaction(fake([{ kind, epoch: null }]).tx, 41, 3)).toEqual({ kind });
    }
  });
  it('rejects invalid inputs and ambiguous or impossible DB success, propagates SQL errors', async () => {
    const f = fake([{ kind: 'advanced', epoch: 5 }]);
    await expect(advanceStaffEpochInTransaction(f.tx, 41, -1)).rejects.toThrow('STAFF_EPOCH_INVALID_INPUT');
    expect(f.request).not.toHaveBeenCalled();
    await expect(advanceStaffEpochInTransaction(f.tx, 41, 3)).rejects.toThrow('STAFF_EPOCH_INVALID_RESULT');
    await expect(advanceStaffEpochInTransaction(fake([{ kind: 'advanced', epoch: MAX_STAFF_EPOCH + 1 }]).tx, 41, MAX_STAFF_EPOCH)).rejects.toThrow('STAFF_EPOCH_INVALID_RESULT');
    await expect(advanceStaffEpochInTransaction(fake([], new Error('DB_UNAVAILABLE')).tx, 41, 3)).rejects.toThrow('DB_UNAVAILABLE');
  });
});
