import { describe,it,expect } from 'vitest';
import { productWithdrawalCapacity } from '@/lib/services/productTargetWithdrawalPurpose';
describe('separate product withdrawal capacity',()=>{
  it('does not let outstanding products inflate ordinary pay',()=>{
    expect(productWithdrawalCapacity(9300,4000,0)).toEqual({totalMinor:9300,ordinaryMinor:5300,outstandingMinor:4000,ordinaryCapacityMinor:5300});
  });
  it('does not subtract product payouts twice',()=>{
    expect(productWithdrawalCapacity(9300,4000,3000)).toEqual({totalMinor:9300,ordinaryMinor:8300,outstandingMinor:1000,ordinaryCapacityMinor:8300});
  });
  it('does not inflate availability from product credit reversals or debt',()=>{
    expect(productWithdrawalCapacity(5000,1000,2000)).toEqual({totalMinor:5000,ordinaryMinor:6000,outstandingMinor:-1000,ordinaryCapacityMinor:5000});
  });
  it('rejects unsafe arithmetic',()=>{
    expect(()=>productWithdrawalCapacity(1.1,100,0)).toThrow();
    expect(()=>productWithdrawalCapacity(100,100,-1)).toThrow();
  });
});