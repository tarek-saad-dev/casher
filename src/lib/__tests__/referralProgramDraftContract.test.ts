import {describe,it,expect} from 'vitest';
import {permanentReferralPreset} from '@/lib/referrals/programRules';
import {parseDraftSave} from '@/lib/referrals/programDraftContract';
const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset('tenant');
const draft={programId:null,expectedVersion:0,name:'Monthly campaign',rules};
describe('draft-only program contract',()=>{
  it('accepts validated rules without a publication or tenant field',()=>{
    expect(parseDraftSave(draft)).toEqual(draft);
  });
  it.each([{tenantId:'other'},{enabled:true},{actorId:8},{expectedVersion:1},{name:''},{programId:'invalid'}])('rejects invalid or forged metadata %o',override=>{
    expect(()=>parseDraftSave({...draft,...override})).toThrow('INVALID_DRAFT');
  });
  it('rejects hidden scope overrides and reward metadata',()=>{
    expect(()=>parseDraftSave({...draft,rules:{...rules,tenantId:'other'}})).toThrow();
    expect(()=>parseDraftSave({...draft,rules:{...rules,reward:{...rules.reward,enabled:true}}})).toThrow();
    expect(()=>parseDraftSave({...draft,rules:{...rules,friendDiscountBps:10000}})).toThrow();
  });
  it('requires an expected version for existing programs',()=>{
    const programId='12345678-1234-1234-1234-123456789abc';
    expect(parseDraftSave({...draft,programId,expectedVersion:1}).expectedVersion).toBe(1);
    expect(()=>parseDraftSave({...draft,programId})).toThrow();
  });
});
