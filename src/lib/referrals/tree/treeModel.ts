import type {ReferralTreeSettings,TreeMilestone} from './treeSettings';

/** Pure referral tree rules. No I/O, so every rule is unit tested. */

export type TreeEdge={parentId:number;childId:number;claimId:number;joinedAt:string|null;returned:boolean;name:string|null};
export type TreeNode={clientId:number;parentId:number;claimId:number;depth:1|2;joinedAt:string|null;returned:boolean;name:string|null};

/** Customers below `rootId`, at most `depth` levels down, breadth first. Each customer appears once
 * (the claims table already allows one referrer per customer; the visited set also stops any cycle). */
export function buildTree(rootId:number,edges:TreeEdge[],depth:1|2,maxNodes=500):TreeNode[]{
 const byParent=new Map<number,TreeEdge[]>();
 for(const e of edges){
  if(e.childId===e.parentId)continue;
  const list=byParent.get(e.parentId)??[];list.push(e);byParent.set(e.parentId,list);
 }
 const seen=new Set<number>([rootId]);
 const out:TreeNode[]=[];
 let frontier=[rootId];
 for(let level=1;level<=depth;level++){
  const next:number[]=[];
  for(const parent of frontier){
   const kids=[...(byParent.get(parent)??[])].sort((a,b)=>(a.joinedAt??'').localeCompare(b.joinedAt??'')||a.claimId-b.claimId);
   for(const k of kids){
    if(seen.has(k.childId)||out.length>=maxNodes)continue;
    seen.add(k.childId);next.push(k.childId);
    out.push({clientId:k.childId,parentId:parent,claimId:k.claimId,depth:level as 1|2,joinedAt:k.joinedAt,returned:k.returned,name:k.name});
   }
  }
  frontier=next;
 }
 return out;
}

export function sortedSteps(steps:TreeMilestone[]){return [...steps].sort((a,b)=>a.size-b.size);}

/** Milestones to grant now and active milestones to take back after a refund shrank the tree. */
export function milestoneChanges(size:number,steps:TreeMilestone[],active:Set<number>,everGranted:Set<number>){
 const grant=sortedSteps(steps).filter(s=>s.size<=size&&!everGranted.has(s.size));
 const revoke=[...active].filter(sz=>sz>size).sort((a,b)=>a-b);
 return {grant,revoke};
}

export function nextMilestone(size:number,steps:TreeMilestone[]){
 const s=sortedSteps(steps).find(x=>x.size>size);
 return s?{...s,needed:s.size-size}:null;
}

/** The highest milestone title the customer holds now. */
export function currentTitle(activeSizes:number[],titles:Map<number,string|null>):string|null{
 let t:string|null=null;
 for(const sz of [...activeSizes].sort((a,b)=>a-b)){const x=titles.get(sz);if(x)t=x;}
 return t;
}

const DAY=/^(\d{4})-(\d{2})-(\d{2})$/;
export function dayNumber(day:string):number{
 const m=DAY.exec(day);if(!m)throw Error('TREE_DAY_INVALID');
 const t=Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3]));
 if(!Number.isFinite(t))throw Error('TREE_DAY_INVALID');
 return Math.round(t/86400000);
}

export type SecondVisitRefusal='DISABLED'|'SAME_INVOICE'|'TOO_SOON'|'TOO_LATE'|'BELOW_MINIMUM';
/** The friend's second paid visit counts when it is another invoice, on a later business day
 * (at least minDaysAfterFirst days after the first visit, so two invoices on one day never count),
 * within the window, and paid at least minPaidEgp. */
export function secondVisitRefusal(s:ReferralTreeSettings['secondVisit'],v:{firstInvoiceId:number;invoiceId:number;firstDay:string;visitDay:string;paidEgp:number}):SecondVisitRefusal|null{
 if(!s.enabled)return 'DISABLED';
 if(v.invoiceId===v.firstInvoiceId)return 'SAME_INVOICE';
 const gap=dayNumber(v.visitDay)-dayNumber(v.firstDay);
 if(gap<s.minDaysAfterFirst)return 'TOO_SOON';
 if(gap>s.maxDaysAfterFirst)return 'TOO_LATE';
 if(!(v.paidEgp>=s.minPaidEgp))return 'BELOW_MINIMUM';
 return null;
}

/** Coins still allowed this month under the cap. A payout that does not fit whole is withheld,
 * never cut: the record then shows the full intended amount for the salon to review. */
export function fitsMonthlyCap(alreadyThisMonth:number,coins:number,cap:number):boolean{
 if(coins<=0)return true;
 return alreadyThisMonth+coins<=cap;
}

/** Egyptian mobile numbers compared on their last 10 digits (01xxxxxxxxx, +201xxxxxxxxx, 201xxxxxxxxx). */
export function phoneKey(raw:string|null|undefined):string|null{
 if(!raw)return null;
 const ascii=raw.replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x0660)).replace(/[\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)-0x06f0));
 const d=ascii.replace(/\D/g,'');
 return d.length>=10?d.slice(-10):null;
}
export function samePhone(a:string|null|undefined,b:string|null|undefined):boolean{
 const x=phoneKey(a),y=phoneKey(b);
 return x!==null&&x===y;
}

/** Days on which one customer brought in `threshold` or more paying friends: shown to staff to review. */
export function sameDayJoinFlags(joinDays:Array<string|null>,threshold:number){
 const counts=new Map<string,number>();
 for(const d of joinDays)if(d)counts.set(d,(counts.get(d)??0)+1);
 return [...counts].filter(([,n])=>n>=threshold).map(([day,count])=>({day,count})).sort((a,b)=>a.day.localeCompare(b.day));
}

/** What another customer sees of someone in their tree: the first name only. */
export function memberVisibleName(name:string|null|undefined):string{
 const first=(name??'').replace(/[\u0000-\u001f<>]/g,'').trim().split(/\s+/)[0]??'';
 return first?first.slice(0,24):'صاحب';
}

export function cairoMonthStartUtc(now:Date):Date{
 // Africa/Cairo month boundary, from the local calendar date in Cairo.
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit'}).formatToParts(now);
 const y=Number(parts.find(p=>p.type==='year')?.value),m=Number(parts.find(p=>p.type==='month')?.value);
 // Cairo is UTC+2 or UTC+3: start at 00:00 Cairo = previous day 21:00/22:00 UTC. Use the earlier, so the
 // window can only be a little wider (stricter cap), never narrower.
 return new Date(Date.UTC(y,m-1,1)-3*3600*1000);
}

export const TREE_KIND_LABEL_AR:Record<string,string>={
 LEVEL2:'صاحب صاحبك دفع أول فاتورة',
 SECOND_VISIT_FRIEND:'رجعت زيارة تانية',
 SECOND_VISIT_REFERRER:'صاحبك رجع زيارة تانية',
 MILESTONE:'شجرتك كبرت',
};
