import type {PartnerProductEvidence,ProductCashSlice} from '@/lib/services/partnerProductAllocationEvidence';
type CashCategory={categoryId:number|null;categoryName:string;totalAmount:number;transactionCount:number};
type Advance={employeeId:number;totalAdvance:number;transactionCount:number};
const exact=(n:number)=>{
 const cents=Math.round(n*100);
 if(!Number.isSafeInteger(cents)||cents<0||Math.abs(n*100-cents)>1e-6)throw Error('Non-exact company amount');
 return cents;
};
function grouped(slices:readonly ProductCashSlice[],by:(row:ProductCashSlice)=>number){
 const groups=new Map<number,{minor:number;count:number}>();
 for(const slice of slices){
   const id=by(slice),prior=groups.get(id)??{minor:0,count:0};
   const minor=prior.minor+slice.allocatedMinor;
   if(!Number.isSafeInteger(minor)||slice.allocatedMinor<=0||slice.allocatedMinor>slice.cashAmountMinor)throw Error('Invalid product cash slice');
   groups.set(id,{minor,count:prior.count+(slice.allocatedMinor===slice.cashAmountMinor?1:0)});
 }
 return groups;
}
function subtract<A>(rows:readonly A[],slices:Map<number,{minor:number;count:number}>,id:(r:A)=>number|null,amount:(r:A)=>number,count:(r:A)=>number,update:(r:A,amount:number,count:number)=>A){
 const used=new Set<number>();
 const result=rows.map(row=>{
   const key=id(row),slice=key===null?undefined:slices.get(key);
   if(!slice)return row;
   if(used.has(key!)||slice.minor>exact(amount(row))||slice.count>count(row))throw Error('Product payout is not covered by company report');
   used.add(key!);return update(row,(exact(amount(row))-slice.minor)/100,count(row)-slice.count);
 });
 if(used.size!==slices.size)throw Error('Product payout is not covered by company report');
 return result;
}
/** Only proved product portions are removed from company summaries; raw cash
 * and employee ledger tables are never modified by this projection. */
export function removePartnerProductCash<T extends Advance>(expenses:number,categories:readonly CashCategory[],advances:readonly T[],evidence?:PartnerProductEvidence){
 if(!evidence)return {totalExpenses:expenses,categories:[...categories],advances:[...advances]};
 const slices=evidence.cashSlices,minor=slices.reduce((sum,s)=>sum+s.allocatedMinor,0);
 if(!Number.isSafeInteger(minor)||minor>exact(expenses))throw Error('Product payout exceeds expense total');
 const companyCategories=subtract(categories,grouped(slices,r=>r.categoryId),r=>r.categoryId,r=>r.totalAmount,r=>r.transactionCount,
   (r,totalAmount,transactionCount)=>({...r,totalAmount,transactionCount}));
 const companyAdvances=subtract(advances,grouped(slices,r=>r.employeeId),r=>r.employeeId,r=>r.totalAdvance,r=>r.transactionCount,
   (r,totalAdvance,transactionCount)=>({...r,totalAdvance,transactionCount}));
 return {totalExpenses:(exact(expenses)-minor)/100,categories:companyCategories,advances:companyAdvances};
}
