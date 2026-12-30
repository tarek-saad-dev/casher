import {describe,it,expect,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {initialCreditDebt,verifyInitialCreditDebt} from '../unifiedEmployeeInitialCreditDebtDraft';
describe('exact initial employee credit debt absorption',()=>{
 it('negative remains negative, exact zero, partial debt and positive prior balance',()=>{
  expect(initialCreditDebt(-1000,-700,300)).toEqual({beforeMinor:-1000,afterMinor:-700,debtAbsorbedMinor:300});
  expect(initialCreditDebt(-700,0,700).debtAbsorbedMinor).toBe(700);
  expect(initialCreditDebt(-600,400,1000).debtAbsorbedMinor).toBe(600);
  expect(initialCreditDebt(100,400,300).debtAbsorbedMinor).toBe(0);
 });
 it('rejects claims without exact immutable before/after or mismatched debt',()=>{
  expect(()=>initialCreditDebt(-600,401,1000)).toThrow();
  expect(()=>verifyInitialCreditDebt({before:null,after:null,debt:100,creditMinor:1000})).toThrow();
  expect(()=>verifyInitialCreditDebt({before:-600,after:400,debt:599,creditMinor:1000})).toThrow();
  expect(verifyInitialCreditDebt({before:-600,after:400,debt:600,creditMinor:1000})).toBe(600);
 });
});