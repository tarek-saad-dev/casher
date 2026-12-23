import {describe,it,expect} from 'vitest';
import {assertCashSettlementCapacity,projectBalancesAfterSettlement,settlementCents} from '../interBranchSettlementMath';
describe('actual interbranch employee cash settlement',()=>{
it('moves 800 against 3000 & -800 and conserves consolidated employee balance',()=>{
expect(()=>assertCashSettlementCapacity(800,3000,-800,1200)).not.toThrow();
expect(projectBalancesAfterSettlement({sourceBalance:3000,destBalance:-800,amount:800})).toEqual({sourceAfter:2200,destAfter:0,totalBefore:2200,totalAfter:2200});
});
it('allows partial only to the lesser of employee balances and verified method liquidity',()=>{
expect(()=>assertCashSettlementCapacity(400,3000,-800,500)).not.toThrow();
expect(()=>assertCashSettlementCapacity(800,3000,-800,799.99)).toThrow();
expect(()=>assertCashSettlementCapacity(800.01,3000,-800,5000)).toThrow();
expect(()=>assertCashSettlementCapacity(100,-3000,-800,5000)).toThrow();
expect(()=>assertCashSettlementCapacity(100,3000,800,5000)).toThrow();
});
it('rejects fractional cents, NaN and nonpositive amounts',()=>{
for(const v of [1.001,NaN,Infinity])expect(()=>settlementCents(v)).toThrow();
expect(()=>assertCashSettlementCapacity(0,3000,-800,5000)).toThrow();
});
});