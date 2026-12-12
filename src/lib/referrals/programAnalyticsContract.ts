export type ProgramAnalyticsGroup={version:number;unit:'CREDIT_MINOR'|'COINS'|'VOUCHER_BPS';grossClaims:number;distinctReferrers:number;appliedClaims:number;reversedClaims:number;positiveAwards:number;grossRewardMinor:number|null;grossCoins:number|null;voucherAllocations:number|null};
export type ProgramAnalyticsReport={programId:string;monthKey:string;grossClaims:number;appliedClaims:number;reversedClaims:number;reversalRateBps:number|null;groups:ProgramAnalyticsGroup[];financiallyEnabled:false};
const count=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
const fail=():never=>{throw Error('INVALID_ANALYTICS_RESPONSE');};
/** No synthetic zeroes and no stale/mismatched report can reach the UI. */
export function parseProgramAnalyticsResponse(body:unknown,programId:string,monthKey:string):ProgramAnalyticsReport{
 if(!body||typeof body!=='object')return fail();
 const b=body as {ok?:unknown;report?:unknown};
 if(b.ok!==true||!b.report||typeof b.report!=='object')return fail();
 const r=b.report as ProgramAnalyticsReport;
 if(r.programId!==programId||r.monthKey!==monthKey||r.financiallyEnabled!==false||
  !count(r.grossClaims)||!count(r.appliedClaims)||!count(r.reversedClaims)||r.appliedClaims+r.reversedClaims!==r.grossClaims||
  r.reversalRateBps!==(r.grossClaims?Math.round(r.reversedClaims/r.grossClaims*10000):null)||
  !Array.isArray(r.groups)||r.groups.length>100)return fail();
 const seen=new Set<string>();let gross=0,applied=0,reversed=0;
 for(const g of r.groups){
  if(!g||!count(g.version)||g.version<1||g.version>10000||!['CREDIT_MINOR','COINS','VOUCHER_BPS'].includes(g.unit)||
   ![g.grossClaims,g.distinctReferrers,g.appliedClaims,g.reversedClaims,g.positiveAwards].every(count)||
   g.grossClaims<1||g.distinctReferrers<1||g.distinctReferrers>g.grossClaims||
   g.appliedClaims+g.reversedClaims!==g.grossClaims||g.positiveAwards>g.grossClaims)return fail();
  const key=g.version+':'+g.unit;if(seen.has(key))return fail();seen.add(key);
  if(g.unit==='CREDIT_MINOR'&&(!count(g.grossRewardMinor)||g.grossCoins!==null||g.voucherAllocations!==null||(g.positiveAwards===0)!==(g.grossRewardMinor===0)))return fail();
  if(g.unit==='COINS'&&(!count(g.grossCoins)||g.grossRewardMinor!==null||g.voucherAllocations!==null||(g.positiveAwards===0)!==(g.grossCoins===0)))return fail();
  if(g.unit==='VOUCHER_BPS'&&(g.voucherAllocations!==g.positiveAwards||g.positiveAwards!==g.grossClaims||g.grossCoins!==null||g.grossRewardMinor!==null))return fail();
  gross+=g.grossClaims;applied+=g.appliedClaims;reversed+=g.reversedClaims;
 }
 if(gross!==r.grossClaims||applied!==r.appliedClaims||reversed!==r.reversedClaims)return fail();
 return r;
}
