/** Current-only projection for the existing partner mapper. No new
 * advance/debt policy; prior periods and overrides remain caller-owned. */
export type UnifiedPartnerProjectionProof={
 month:string;ordinaryAccruedMinor:number;productNetMinor:number;cashMinor:number;retailCashPaidMinor:number;
 retailSettlementCreditsMinor:number;retailSettlementDebitsMinor:number;attributionReview:boolean;
};
type Existing={month:string;salaryMinor:number;combinedTargetMinor:number;advanceMinor:number;payoutMinor:number;
 allocatedRetailAdvanceMinor:number;allocatedRetailPayoutMinor:number;settlementCreditsMinor:number;settlementDebitsMinor:number;
 legacyRetailSettlementCreditsMinor:number;legacyRetailSettlementDebitsMinor:number};
const exact=(n:number,signed=false)=>{if(!Number.isSafeInteger(n)||(!signed&&n<0))throw Error('Invalid exact partner projection');return n;};
const check=(a:number,b:number)=>{if(exact(a,true)!==exact(b,true))throw Error('يحتاج مراجعة: دليل توزيع تارجت المنتجات لا يطابق التقرير');};
export function projectUnifiedPartnerBucketsDraft(raw:Existing,proof:UnifiedPartnerProjectionProof){
 if(raw.month<'2026-12')return null;
 if(proof.month!==raw.month||proof.attributionReview)throw Object.assign(new Error('يحتاج مراجعة: مصادر استحقاقات الموظف أو تسوياته غير مثبتة بالكامل'),{statusCode:409});
 const salary=exact(raw.salaryMinor),target=exact(raw.combinedTargetMinor,true),ordinary=exact(proof.ordinaryAccruedMinor);
 check(salary+target,ordinary+exact(proof.productNetMinor,true));
 const ordinaryTarget=ordinary-salary;if(ordinaryTarget<0)throw Error('Ordinary payroll target cannot be negative');
 check(exact(raw.advanceMinor)+exact(raw.payoutMinor),exact(proof.cashMinor));
 check(exact(raw.allocatedRetailAdvanceMinor)+exact(raw.allocatedRetailPayoutMinor),exact(proof.retailCashPaidMinor));
 const advance=raw.advanceMinor-raw.allocatedRetailAdvanceMinor,payout=raw.payoutMinor-raw.allocatedRetailPayoutMinor;
 const credit=exact(raw.settlementCreditsMinor)-exact(raw.legacyRetailSettlementCreditsMinor)-exact(proof.retailSettlementCreditsMinor);
 const debit=exact(raw.settlementDebitsMinor)-exact(raw.legacyRetailSettlementDebitsMinor)-exact(proof.retailSettlementDebitsMinor);
 if(Math.min(advance,payout,credit,debit)<0)throw Error('Retail exclusion exceeds exact physical withdrawals or settlement');
 return{ordinaryAccruedMinor:ordinary,ordinaryTargetMinor:ordinaryTarget,advanceMinor:advance,payoutMinor:payout,settlementCreditsMinor:credit,settlementDebitsMinor:debit};
}
