/**
 * CUT CLUB referral tree settings (owner design, 2026-12-24 call).
 *
 * Today's level-1 reward is unchanged and is NOT configured here: the referrer gets the approved
 * coins program reward (25 coins) and 1 gem when a friend pays a first invoice.
 * The tree adds, on top of that:
 *  - second visit: when the friend comes back for a second paid visit, both get coins;
 *  - level 2: when the friend refers someone, the original referrer gets a small amount;
 *    coins stop at two levels, never deeper (whole-tree payout was declined: pyramid-like, fake accounts);
 *  - milestones on tree size (people within `depth` levels): gems, coins and a title, once each.
 * Every amount below is a suggestion waiting for the owner's review. Pure module: no I/O.
 */

export type TreeMilestone={size:number;coins:number;gems:number;titleAr:string|null};
export type ReferralTreeSettings={
 secondVisit:{enabled:boolean;friendCoins:number;referrerCoins:number;minPaidEgp:number;minDaysAfterFirst:number;maxDaysAfterFirst:number};
 level2:{enabled:boolean;coins:number};
 milestones:{enabled:boolean;depth:1|2;steps:TreeMilestone[]};
 limits:{monthlyCoinCap:number;sameDayJoinFlag:number};
};

export const DEFAULT_REFERRAL_TREE_SETTINGS:ReferralTreeSettings={
 secondVisit:{enabled:true,friendCoins:15,referrerCoins:15,minPaidEgp:100,minDaysAfterFirst:3,maxDaysAfterFirst:90},
 level2:{enabled:true,coins:5},
 milestones:{enabled:true,depth:2,steps:[
  {size:5,coins:25,gems:0,titleAr:null},
  {size:10,coins:0,gems:1,titleAr:'صانع شبكة'},
  {size:25,coins:0,gems:3,titleAr:'سفير CUT'},
  {size:50,coins:100,gems:5,titleAr:'أسطورة CUT'},
 ]},
 limits:{monthlyCoinCap:300,sameDayJoinFlag:3},
};

export class TreeSettingsError extends Error{
 constructor(public code:string,public field?:string){super(code);}
}

const MAX_COINS=10000,MAX_GEMS=20,MAX_STEPS=8,MAX_SIZE=1000;
function int(v:unknown,field:string,min:number,max:number):number{
 const n=typeof v==='number'?v:typeof v==='string'&&/^\d+$/.test(v.trim())?Number(v):NaN;
 if(!Number.isSafeInteger(n)||n<min||n>max)throw new TreeSettingsError('TREE_SETTING_INVALID',field);
 return n;
}
function bool(v:unknown,field:string):boolean{
 if(typeof v!=='boolean')throw new TreeSettingsError('TREE_SETTING_INVALID',field);
 return v;
}
function obj(v:unknown,field:string):Record<string,unknown>{
 if(!v||typeof v!=='object'||Array.isArray(v))throw new TreeSettingsError('TREE_SETTING_INVALID',field);
 return v as Record<string,unknown>;
}
function only(o:Record<string,unknown>,keys:string[],field:string){
 for(const k of Object.keys(o))if(!keys.includes(k))throw new TreeSettingsError('TREE_SETTING_UNKNOWN',field+'.'+k);
}
function title(v:unknown,field:string):string|null{
 if(v===null||v===undefined||v==='')return null;
 if(typeof v!=='string')throw new TreeSettingsError('TREE_SETTING_INVALID',field);
 const t=v.replace(/\s+/g,' ').trim();
 // Plain words only: the title is shown to customers on the website and at the cashier.
 if(!t.length||t.length>40||/[<>{}\\]|https?:/i.test(t)||/[\u0000-\u001f]/.test(t))throw new TreeSettingsError('TREE_SETTING_INVALID',field);
 return t;
}

/** Strict parse: every field required, no unknown keys, bounded numbers. */
export function parseReferralTreeSettings(input:unknown):ReferralTreeSettings{
 const root=obj(input,'settings');only(root,['secondVisit','level2','milestones','limits'],'settings');
 const sv=obj(root.secondVisit,'secondVisit');only(sv,['enabled','friendCoins','referrerCoins','minPaidEgp','minDaysAfterFirst','maxDaysAfterFirst'],'secondVisit');
 const l2=obj(root.level2,'level2');only(l2,['enabled','coins'],'level2');
 const ms=obj(root.milestones,'milestones');only(ms,['enabled','depth','steps'],'milestones');
 const lim=obj(root.limits,'limits');only(lim,['monthlyCoinCap','sameDayJoinFlag'],'limits');
 const minDays=int(sv.minDaysAfterFirst,'secondVisit.minDaysAfterFirst',1,60);
 const maxDays=int(sv.maxDaysAfterFirst,'secondVisit.maxDaysAfterFirst',1,365);
 if(maxDays<minDays)throw new TreeSettingsError('TREE_SETTING_INVALID','secondVisit.maxDaysAfterFirst');
 const depth=int(ms.depth,'milestones.depth',1,2) as 1|2;
 if(!Array.isArray(ms.steps)||ms.steps.length>MAX_STEPS)throw new TreeSettingsError('TREE_SETTING_INVALID','milestones.steps');
 const steps=ms.steps.map((raw,i)=>{
  const s=obj(raw,'milestones.steps.'+i);only(s,['size','coins','gems','titleAr'],'milestones.steps.'+i);
  const step={size:int(s.size,`milestones.steps.${i}.size`,2,MAX_SIZE),coins:int(s.coins,`milestones.steps.${i}.coins`,0,MAX_COINS),
   gems:int(s.gems,`milestones.steps.${i}.gems`,0,MAX_GEMS),titleAr:title(s.titleAr,`milestones.steps.${i}.titleAr`)};
  if(!step.coins&&!step.gems&&!step.titleAr)throw new TreeSettingsError('TREE_SETTING_EMPTY_MILESTONE',`milestones.steps.${i}`);
  return step;
 }).sort((a,b)=>a.size-b.size);
 for(let i=1;i<steps.length;i++)if(steps[i].size===steps[i-1].size)throw new TreeSettingsError('TREE_SETTING_DUPLICATE_MILESTONE','milestones.steps');
 return {
  secondVisit:{enabled:bool(sv.enabled,'secondVisit.enabled'),friendCoins:int(sv.friendCoins,'secondVisit.friendCoins',0,MAX_COINS),
   referrerCoins:int(sv.referrerCoins,'secondVisit.referrerCoins',0,MAX_COINS),minPaidEgp:int(sv.minPaidEgp,'secondVisit.minPaidEgp',0,100000),
   minDaysAfterFirst:minDays,maxDaysAfterFirst:maxDays},
  level2:{enabled:bool(l2.enabled,'level2.enabled'),coins:int(l2.coins,'level2.coins',0,MAX_COINS)},
  milestones:{enabled:bool(ms.enabled,'milestones.enabled'),depth,steps},
  limits:{monthlyCoinCap:int(lim.monthlyCoinCap,'limits.monthlyCoinCap',0,100000),sameDayJoinFlag:int(lim.sameDayJoinFlag,'limits.sameDayJoinFlag',2,100)},
 };
}

/** Stored settings that no longer parse never pay anything out: fall back to the defaults is NOT done
 * silently for payouts; callers get null and skip. Reads for display use the defaults instead. */
export function readStoredTreeSettings(json:unknown):ReferralTreeSettings|null{
 if(typeof json!=='string')return null;
 try{return parseReferralTreeSettings(JSON.parse(json));}catch{return null;}
}

export function referralTreeEnabled():boolean{return process.env.CUT_CLUB_REFERRAL_TREE_ENABLED==='true';}
/** Admin settings and tree view can open before payouts, so the owner can set the numbers first. */
export function referralTreeAdminEnabled():boolean{
 return referralTreeEnabled()||process.env.CUT_CLUB_REFERRAL_TREE_ADMIN_ENABLED==='true';
}
