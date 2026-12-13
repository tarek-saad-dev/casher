import { describe, expect, it, vi } from 'vitest';
import type { ConnectionPool } from 'mssql';
import { assertStaffEpochStagingDatabase, readStagingLoginSnapshot, staffEpochProof, staffEpochStagingRequested } from './staffEpochStaging';

function fake(identity: unknown, rows: unknown = []) {
  const query = vi.fn(async (text:string) => ({recordset:text.includes('DB_NAME()') ? identity : rows}));
  const input = vi.fn(() => ({query}));
  const request = vi.fn(() => ({query,input}));
  return {pool:{request} as unknown as ConnectionPool,query,input};
}
describe('strict isolated staff epoch integration',()=>{
  it('is disabled unless explicitly requested',()=>{
    expect(staffEpochStagingRequested({} as NodeJS.ProcessEnv)).toBe(false);
    expect(staffEpochStagingRequested({STAFF_EPOCH_STAGING_ONLY:'true'} as NodeJS.ProcessEnv)).toBe(false);
    expect(staffEpochStagingRequested({STAFF_EPOCH_STAGING_ONLY:'1'} as NodeJS.ProcessEnv)).toBe(true);
  });
  it('refuses production, wrong principal and ambiguous identity before credential lookup',async()=>{
    for(const rows of [[{db:'last132',login:'drvo_agent'}],[{db:'last132_agent',login:'sa'}],[],[{db:'last132_agent',login:'drvo_agent'},{db:'last132_agent',login:'drvo_agent'}]]) {
      const f=fake(rows);
      await expect(readStagingLoginSnapshot(f.pool,'fixture')).rejects.toThrow('STAFF_EPOCH_STAGING_IDENTITY_REQUIRED');
      expect(f.query).toHaveBeenCalledTimes(1);
      expect(f.input).not.toHaveBeenCalled();
    }
  });
  it('reads credential and epoch together with locking and bound login input',async()=>{
    const rows=[{UserID:41,StoredPassword:'fixture',CredentialEpoch:2}];
    const f=fake([{db:'last132_agent',login:'drvo_agent'}],rows);
    await expect(readStagingLoginSnapshot(f.pool,'fixture')).resolves.toEqual({recordset:rows});
    expect(f.input).toHaveBeenCalledWith('loginName','fixture');
    const text=f.query.mock.calls[1][0];
    expect(text).toContain('u.Password AS StoredPassword');
    expect(text).toContain('AS CredentialEpoch');
    expect(text.match(/HOLDLOCK/g)).toHaveLength(2);
    expect(text).not.toContain('NOLOCK');
    expect(staffEpochProof(rows[0].CredentialEpoch,123)).toEqual({epoch:2,issuedAt:123});
  });
  it('rejects malformed proof rather than defaulting to zero',()=>{
    for(const epoch of [undefined,null,'0',-1,1.5,2147483648])expect(()=>staffEpochProof(epoch,123)).toThrow('STAFF_EPOCH_PROOF_INVALID');
    expect(staffEpochProof(0,123)).toEqual({epoch:0,issuedAt:123});
    expect(()=>staffEpochProof(0,NaN)).toThrow('STAFF_EPOCH_PROOF_INVALID');
  });
});
