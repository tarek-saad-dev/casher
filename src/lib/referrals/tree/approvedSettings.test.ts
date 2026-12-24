import {describe,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {APPROVED} from '../../../../scripts/referrals/referral-tree-settings-admin';
import {DEFAULT_REFERRAL_TREE_SETTINGS,parseReferralTreeSettings} from './treeSettings';
describe('owner-approved referral tree numbers',()=>{
 it('parse unchanged and match the numbers the owner was shown',()=>{
  expect(parseReferralTreeSettings(APPROVED)).toEqual(APPROVED);
  expect(APPROVED).toEqual(DEFAULT_REFERRAL_TREE_SETTINGS);
 });
});
