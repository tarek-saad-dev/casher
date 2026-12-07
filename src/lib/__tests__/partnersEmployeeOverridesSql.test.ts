import {describe,it,expect} from 'vitest';
import {canonicalMonth,decodeMonth,monthHash,emptyRevision} from '@/lib/reports/partnersEmployeeOverridesSql';
import {applyFieldAdjust} from '@/lib/reports/partnersEmployeeOverrides';
describe('SQL partner override canonical financial payload',()=>{
 it('preserves a fixed zero and fixed amount regardless of live recalculation',()=>{
   const payload=canonicalMonth({22:{salaryAndTarget:6000,advanceExcess:0}});
   const row=decodeMonth(payload,monthHash(payload))[22];
   expect(applyFieldAdjust(9000,row.salaryAndTarget).value).toBe(6000);
   expect(applyFieldAdjust(900,row.advanceExcess).value).toBe(0);
 });
 it('rejects changed payload and noncanonical JSON even if its hash matches',()=>{
   expect(()=>decodeMonth('{"22":{"salaryAndTarget":5}}',emptyRevision)).toThrow();
   const malformed='{"22":{"salaryAndTarget":{"mode":"static","value":null}}}';
   expect(()=>decodeMonth(malformed,monthHash(malformed))).toThrow();
 });
 it('retains dynamic rule semantics and represents an explicit reset',()=>{
   const payload=canonicalMonth({22:{salaryAndTarget:{mode:'subtract_amt',value:1000}}});
   expect(applyFieldAdjust(9000,decodeMonth(payload,monthHash(payload))[22].salaryAndTarget).value).toBe(8000);
   expect(monthHash(canonicalMonth({}))).toBe(emptyRevision);
 });
});
