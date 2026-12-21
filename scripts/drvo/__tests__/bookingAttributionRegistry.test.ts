import { describe, expect, it } from 'vitest';
import { inspectBookingAttributionRegistry as inspect } from '../booking-attribution-registry';

const first = {migrationId:1,migrationKey:'base',checksum:'a'.repeat(64),legacyChecksums:['c'.repeat(64)]};
const candidate = {migrationId:2,migrationKey:'booking-marketing-attribution',checksum:'b'.repeat(64)};
const baseRow = {id:1,key:'base',checksum:first.checksum};
const row = {id:2,key:candidate.migrationKey,checksum:candidate.checksum};
describe('attribution staging registry admission', () => {
  it('admits only a registered and exactly applied complete manifest', () => {
    expect(inspect([first,candidate],[baseRow,row],candidate)).toEqual({ready:true,blockers:[]});
  });
  it('does not admit a provisional candidate even if its row exists', () => {
    expect(inspect([first],[baseRow,row],candidate)).toMatchObject({ready:false,blockers:expect.arrayContaining(['candidate-not-canonically-registered','manifest-gap:2'])});
  });
  it('blocks missing predecessor and pending candidate', () => {
    expect(inspect([first,candidate],[],candidate).blockers).toEqual(expect.arrayContaining(['missing-applied:1','missing-applied:2','candidate-not-exactly-applied']));
  });
  it('blocks ID/key collisions and drift', () => {
    expect(inspect([first,candidate],[{...baseRow,checksum:'d'.repeat(64)},{...row,key:'unrelated'}],candidate).blockers).toEqual(expect.arrayContaining(['checksum-mismatch:1','unknown-or-conflicting-applied:2','candidate-not-exactly-applied']));
  });
  it('blocks duplicates and unknown later ledger records', () => {
    expect(inspect([first,candidate],[baseRow,row,row,{id:3,key:'unexpected',checksum:'a'.repeat(64)}],candidate).blockers).toEqual(expect.arrayContaining(['duplicate-ledger-identity','unknown-or-conflicting-applied:3']));
  });
  it('honors only declared legacy checksums for predecessors', () => {
    expect(inspect([first,candidate],[{...baseRow,checksum:first.legacyChecksums[0]},row],candidate).ready).toBe(true);
  });
  it('requires the new candidate exact checksum, even if a legacy alias exists', () => {
    const withAlias = {...candidate,legacyChecksums:['e'.repeat(64)]};
    expect(inspect([first,withAlias],[baseRow,{...row,checksum:withAlias.legacyChecksums[0]}],candidate).ready).toBe(false);
  });
});
