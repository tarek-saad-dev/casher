import {describe,it,expect} from 'vitest';
import {decemberBlockReason,decemberErrorMessage,decemberGroupSwitchBlock,decemberFriendTier,type DecemberPreview} from './posUx';
const ready:DecemberPreview={active:true,registered:true,identityReview:false,alreadyRedeemed:false,firstVisit:true,studentVerified:false,clubLinked:false,confirmed:0,pending:0,partialPercent:10,eligibleServiceIds:[9,10,20]};
const line={ProID:9,EmpID:5,Dis:0,DisVal:0};
describe('December cashier guidance',()=>{
 it('blocks before authoritative preview and identity approval',()=>{
  expect(decemberBlockReason(null,[line],true)).not.toBeNull();
  expect(decemberBlockReason({...ready,registered:false},[line],true)).toContain('اعتمد');
  expect(decemberBlockReason({...ready,identityReview:true},[line],true)).not.toBeNull();
 });
 it('blocks inactive or consumed campaign and unavailable checkout',()=>{
  expect(decemberBlockReason({...ready,active:false},[line],true)).not.toBeNull();
  expect(decemberBlockReason({...ready,alreadyRedeemed:true},[line],true)).not.toBeNull();
  expect(decemberBlockReason(ready,[line],false)).not.toBeNull();
 });
 it('rejects empty, mixed, package, staffless or discounted cart',()=>{
  expect(decemberBlockReason(ready,[],true)).not.toBeNull();
  expect(decemberBlockReason(ready,[line,{...line,ProID:39}],true)).not.toBeNull();
  expect(decemberBlockReason(ready,[{...line,packageMeta:{}}],true)).not.toBeNull();
  expect(decemberBlockReason(ready,[{...line,EmpID:0}],true)).not.toBeNull();
  expect(decemberBlockReason(ready,[{...line,Dis:10}],true)).not.toBeNull();
  expect(decemberBlockReason(ready,[{...line,DisVal:10}],true)).not.toBeNull();
  expect(decemberBlockReason({...ready,eligibleServiceIds:undefined},[line],true)).not.toBeNull();
 });
 it('allows verified eligible cart, without claiming server acceptance',()=>{
  expect(decemberBlockReason(ready,[line],true)).toBeNull();
 });
 it('translates registration and duplicate errors without displaying technical codes',()=>{
  expect(decemberErrorMessage('DECEMBER_REGISTRATION_REQUIRED')).toContain('اعتمد');
  expect(decemberErrorMessage('IDENTITY_MISMATCH')).toContain('لا يطابق');
  expect(decemberErrorMessage('unknown')).not.toContain('unknown');
  expect(decemberErrorMessage('constructor')).toBeTypeOf('string');
 });
});

describe('group switching',()=>{
 const empty={items:0,discountPercent:0,discountValue:0,editing:false,handoff:false,busy:false,claim:false,notes:''};
 it('only allows safe empty-cart navigation',()=>{
  expect(decemberGroupSwitchBlock(empty)).toBeNull();
  for(const change of [{items:1},{discountPercent:10},{discountValue:5},{editing:true},{handoff:true},{busy:true},{claim:true},{notes:'current sale'}]){
   expect(decemberGroupSwitchBlock({...empty,...change})).not.toBeNull();
  }
 });
 it('uses configured highest tier, not additive referrals',()=>{
  const rates=[20,45,75] as const;
  expect([0,1,2,3,4].map(n=>decemberFriendTier(n,rates))).toEqual([0,20,45,75,75]);
 });
});
