import {describe,expect,it} from 'vitest';
import {DEFAULT_REFERRAL_TREE_SETTINGS,parseReferralTreeSettings,readStoredTreeSettings,TreeSettingsError} from './treeSettings';
import {buildTree,currentTitle,fitsMonthlyCap,memberVisibleName,milestoneChanges,nextMilestone,phoneKey,sameDayJoinFlags,samePhone,secondVisitRefusal,cairoMonthStartUtc} from './treeModel';

const clone=()=>JSON.parse(JSON.stringify(DEFAULT_REFERRAL_TREE_SETTINGS));
const code=(f:()=>unknown)=>{try{f();return null;}catch(e){return e instanceof TreeSettingsError?[e.code,e.field]:e;}};

describe('referral tree settings',()=>{
 it('accepts the suggested defaults and round-trips them',()=>{
  expect(parseReferralTreeSettings(clone())).toEqual(DEFAULT_REFERRAL_TREE_SETTINGS);
  expect(readStoredTreeSettings(JSON.stringify(DEFAULT_REFERRAL_TREE_SETTINGS))).toEqual(DEFAULT_REFERRAL_TREE_SETTINGS);
 });
 it('keeps coin payouts to two levels: milestone depth is 1 or 2, never deeper',()=>{
  const s=clone();s.milestones.depth=3;
  expect(code(()=>parseReferralTreeSettings(s))).toEqual(['TREE_SETTING_INVALID','milestones.depth']);
 });
 it('refuses unknown keys, negatives, non-integers and an inverted visit window',()=>{
  const a=clone();a.level3={coins:1};
  expect(code(()=>parseReferralTreeSettings(a))).toEqual(['TREE_SETTING_UNKNOWN','settings.level3']);
  const b=clone();b.level2.coins=-1;
  expect(code(()=>parseReferralTreeSettings(b))).toEqual(['TREE_SETTING_INVALID','level2.coins']);
  const c=clone();c.secondVisit.friendCoins=2.5;
  expect(code(()=>parseReferralTreeSettings(c))).toEqual(['TREE_SETTING_INVALID','secondVisit.friendCoins']);
  const d=clone();d.secondVisit.minDaysAfterFirst=30;d.secondVisit.maxDaysAfterFirst=10;
  expect(code(()=>parseReferralTreeSettings(d))).toEqual(['TREE_SETTING_INVALID','secondVisit.maxDaysAfterFirst']);
  const e=clone();e.secondVisit.minDaysAfterFirst=0;
  expect(code(()=>parseReferralTreeSettings(e))).toEqual(['TREE_SETTING_INVALID','secondVisit.minDaysAfterFirst']);
 });
 it('sorts milestones, refuses duplicates, empty rewards and unsafe titles',()=>{
  const a=clone();a.milestones.steps.reverse();
  expect(parseReferralTreeSettings(a).milestones.steps.map(s=>s.size)).toEqual([5,10,25,50]);
  const b=clone();b.milestones.steps[1].size=5;
  expect(code(()=>parseReferralTreeSettings(b))).toEqual(['TREE_SETTING_DUPLICATE_MILESTONE','milestones.steps']);
  const c=clone();c.milestones.steps[0]={size:3,coins:0,gems:0,titleAr:null};
  expect(code(()=>parseReferralTreeSettings(c))).toEqual(['TREE_SETTING_EMPTY_MILESTONE','milestones.steps.0']);
  const d=clone();d.milestones.steps[1].titleAr='<b>x</b>';
  expect(code(()=>parseReferralTreeSettings(d))).toEqual(['TREE_SETTING_INVALID','milestones.steps.1.titleAr']);
  const e=clone();e.milestones.steps[1].titleAr='  سفير   CUT ';
  expect(parseReferralTreeSettings(e).milestones.steps[1].titleAr).toBe('سفير CUT');
 });
 it('treats a stored value that no longer parses as no settings (no payouts)',()=>{
  expect(readStoredTreeSettings('{"level2":{}}')).toBeNull();
  expect(readStoredTreeSettings('not json')).toBeNull();
 });
});

describe('referral tree model',()=>{
 const e=(parentId:number,childId:number,claimId:number,joinedAt='2026-12-01',returned=false)=>({parentId,childId,claimId,joinedAt,returned,name:'n'+childId});
 it('builds two levels below the root and nothing deeper',()=>{
  const nodes=buildTree(1,[e(1,2,10),e(1,3,11),e(2,4,12),e(4,5,13),e(3,6,14)],2);
  expect(nodes.map(n=>[n.clientId,n.depth])).toEqual([[2,1],[3,1],[4,2],[6,2]]);
  expect(buildTree(1,[e(1,2,10),e(2,4,12)],1).map(n=>n.clientId)).toEqual([2]);
 });
 it('never loops or lists a customer twice, even on bad data',()=>{
  const nodes=buildTree(1,[e(1,2,10),e(2,1,11),e(2,2,12),e(1,2,13)],2);
  expect(nodes.map(n=>n.clientId)).toEqual([2]);
 });
 it('grants each milestone once and takes back the ones a smaller tree no longer reaches',()=>{
  const steps=DEFAULT_REFERRAL_TREE_SETTINGS.milestones.steps;
  expect(milestoneChanges(12,steps,new Set(),new Set()).grant.map(s=>s.size)).toEqual([5,10]);
  expect(milestoneChanges(12,steps,new Set([5]),new Set([5])).grant.map(s=>s.size)).toEqual([10]);
  expect(milestoneChanges(9,steps,new Set([5,10]),new Set([5,10]))).toEqual({grant:[],revoke:[10]});
  expect(nextMilestone(7,steps)).toMatchObject({size:10,needed:3,gems:1});
  expect(nextMilestone(60,steps)).toBeNull();
  expect(currentTitle([5,10,25],new Map(steps.map(s=>[s.size,s.titleAr])))).toBe('سفير CUT');
  expect(currentTitle([5],new Map(steps.map(s=>[s.size,s.titleAr])))).toBeNull();
 });
 it('counts the second visit only on a later day, inside the window, above the minimum',()=>{
  const sv=DEFAULT_REFERRAL_TREE_SETTINGS.secondVisit;
  const v={firstInvoiceId:1,invoiceId:2,firstDay:'2026-12-01',visitDay:'2026-12-10',paidEgp:180};
  expect(secondVisitRefusal(sv,v)).toBeNull();
  expect(secondVisitRefusal(sv,{...v,invoiceId:1})).toBe('SAME_INVOICE');
  expect(secondVisitRefusal(sv,{...v,visitDay:'2026-12-01'})).toBe('TOO_SOON');
  expect(secondVisitRefusal(sv,{...v,visitDay:'2026-12-03'})).toBe('TOO_SOON');
  expect(secondVisitRefusal(sv,{...v,visitDay:'2026-12-04'})).toBeNull();
  expect(secondVisitRefusal(sv,{...v,visitDay:'2027-03-02'})).toBe('TOO_LATE');
  expect(secondVisitRefusal(sv,{...v,paidEgp:99.99})).toBe('BELOW_MINIMUM');
  expect(secondVisitRefusal({...sv,enabled:false},v)).toBe('DISABLED');
 });
 it('withholds a payout that does not fit the monthly cap whole',()=>{
  expect(fitsMonthlyCap(285,15,300)).toBe(true);
  expect(fitsMonthlyCap(290,15,300)).toBe(false);
  expect(fitsMonthlyCap(0,1,0)).toBe(false);
  expect(fitsMonthlyCap(500,0,300)).toBe(true);
 });
 it('matches one phone number written different ways, and never empty numbers',()=>{
  expect(phoneKey('+20 100 123 4567')).toBe('1001234567');
  expect(samePhone('01001234567','201001234567')).toBe(true);
  expect(samePhone('٠١٠٠١٢٣٤٥٦٧','01001234567')).toBe(true);
  expect(samePhone('01001234567','01001234568')).toBe(false);
  expect(samePhone(null,null)).toBe(false);
  expect(samePhone('123','123')).toBe(false);
 });
 it('flags days with many joins, shows first names only, and starts the cap month in Cairo',()=>{
  expect(sameDayJoinFlags(['2026-12-01','2026-12-01','2026-12-01','2026-12-02',null],3)).toEqual([{day:'2026-12-01',count:3}]);
  expect(memberVisibleName('  محمد أحمد علي ')).toBe('محمد');
  expect(memberVisibleName(null)).toBe('صاحب');
  expect(memberVisibleName('<script>')).toBe('script');
  const start=cairoMonthStartUtc(new Date('2026-12-24T10:00:00Z'));
  expect(start.toISOString()).toBe('2026-11-30T21:00:00.000Z');
 });
});
