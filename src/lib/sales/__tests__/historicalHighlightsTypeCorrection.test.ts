import {describe,it,expect,vi} from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({sql:{}}));
import { historicalEligibility,historicalFingerprint,assertTypeOnlyChange,historicalHighlightsEnabled,type HistoricalTypeState } from '../historicalHighlightsTypeCorrection';
const base:HistoricalTypeState={
 head:{InvoiceType:'مبيعات بالكارت',InvoiceId:12128,GrandTotal:900,BranchID:77},
 target:{DetailId:39331,ProductId:1057,ProductName:'Full Highlights',LineNet:800,RecordedLineType:null,CatalogType:null,CategoryType:null},
 lines:[{DetailId:39331,ProductId:1057,RecordedLineType:null,EmpID:9,SValue:800},{DetailId:39332,RecordedLineType:'pro',SValue:100}],
 payments:[{ID:5,PayValue:900,PaymentMethodID:2}],cash:[{ID:6,Amount:900,InOut:'in',IsReversed:false,ReversalOfId:null,HasReversalChild:false}],
 enabledTriggerCount:0,triggerDefinitionVisible:true,
};
const clone=()=>structuredClone(base);
describe('exact historical #12128 service classification',()=>{
 it('accepts either proven sale type and unknown historical kind, not explicit product or service',()=>{
   expect(historicalEligibility(base)).toBeNull();
   const alternate=clone();alternate.head.InvoiceType='مبيعات';expect(historicalEligibility(alternate)).toBeNull();
   for(const field of ['RecordedLineType','CatalogType','CategoryType']){
     const conflict=clone();conflict.target[field]='product';expect(historicalEligibility(conflict)).not.toBeNull();
   }
   const typed=clone();typed.target.RecordedLineType='serv';expect(historicalEligibility(typed)).not.toBeNull();
 });
 it('rejects wrong item, amount, invoice, reversal, triggers or incomplete receipt',()=>{
   const cases=[(s:HistoricalTypeState)=>s.target.DetailId=39332,(s:HistoricalTypeState)=>s.target.LineNet=799.99,
     (s:HistoricalTypeState)=>s.target.ProductId=7,(s:HistoricalTypeState)=>s.head.InvoiceId=12129,
     (s:HistoricalTypeState)=>s.cash[0]!.HasReversalChild=true,(s:HistoricalTypeState)=>s.enabledTriggerCount=1,
     (s:HistoricalTypeState)=>s.triggerDefinitionVisible=false,(s:HistoricalTypeState)=>s.cash[0]!.Amount=899.99];
   for(const alter of cases){const s=clone();alter(s);expect(historicalEligibility(s)).not.toBeNull();}
 });
 it('allows only historical recorded type change; receipt, employee, amount or any other line changes fail',()=>{
   const s=clone();s.target.RecordedLineType='serv';s.lines[0]!.RecordedLineType='serv';
   expect(()=>assertTypeOnlyChange(base,s)).not.toThrow();
   expect(historicalFingerprint(base)).not.toBe(historicalFingerprint(s));
   for(const alter of [(r:HistoricalTypeState)=>r.cash[0]!.Amount=901,(r:HistoricalTypeState)=>r.lines[0]!.EmpID=10,(r:HistoricalTypeState)=>r.head.GrandTotal=901,(r:HistoricalTypeState)=>r.lines[1]!.RecordedLineType='serv']){
     const changed=structuredClone(s);alter(changed);expect(()=>assertTypeOnlyChange(base,changed)).toThrow();
   }
 });
 it('correction is default off unless exact flag is true',()=>{
   vi.stubEnv('CUT_HISTORICAL_12128_TYPE_CORRECTION_ENABLED','');expect(historicalHighlightsEnabled()).toBe(false);
   vi.stubEnv('CUT_HISTORICAL_12128_TYPE_CORRECTION_ENABLED','false');expect(historicalHighlightsEnabled()).toBe(false);
   vi.stubEnv('CUT_HISTORICAL_12128_TYPE_CORRECTION_ENABLED','true');expect(historicalHighlightsEnabled()).toBe(true);
   vi.unstubAllEnvs();
 });
});
