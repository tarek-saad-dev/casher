import { describe, expect, it } from 'vitest';
import { growthViewScope, matchesGrowthViewScope } from './growthViewScope';

const gleem = {branchId:7,branchCode:'GLEEM'};
const camp = {branchId:9,branchCode:'CAMP_CAESAR'};
describe('growth view scope', () => {
  it('suspends the report while switching and until an authenticated view branch exists', () => {
    expect(growthViewScope(3,gleem,true)).toBeNull();
    expect(growthViewScope(null,gleem,false)).toBeNull();
    expect(growthViewScope(3,null,false)).toBeNull();
    expect(growthViewScope(3,{branchId:0,branchCode:'GLEEM'},false)).toBeNull();
  });
  it('changes the component key on branch or user switch', () => {
    const current = growthViewScope(3,gleem,false)!;
    expect(growthViewScope(3,camp,false)?.key).not.toBe(current.key);
    expect(growthViewScope(4,gleem,false)?.key).not.toBe(current.key);
    expect(growthViewScope(3,{...gleem},false)?.key).toBe(current.key);
  });
  it('rejects late previous-branch, missing and mismatched scope responses', () => {
    const scope = growthViewScope(3,camp,false)!;
    expect(matchesGrowthViewScope(scope,{id:9,code:'CAMP_CAESAR'})).toBe(true);
    for (const result of [{id:7,code:'GLEEM'},{id:9,code:'GLEEM'},{id:7,code:'CAMP_CAESAR'},{code:'CAMP_CAESAR'},null]) {
      expect(matchesGrowthViewScope(scope,result)).toBe(false);
    }
  });
});
