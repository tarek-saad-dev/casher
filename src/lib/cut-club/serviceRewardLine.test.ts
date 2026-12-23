import {describe,expect,it} from 'vitest';
import {findServiceRewardLine,serviceRewardBlockedReason} from './serviceRewardLine';
const line=(id:string,ProID:number,o:Partial<{Qty:number;SPrice:number;Dis:number;DisVal:number}>={})=>
  ({id,ProID,Qty:1,SPrice:200,Dis:0,DisVal:0,...o});
const v=(itemType:string,serviceId:number|null,value:number|null=null)=>({item:{itemType,serviceId,value}});
describe('service rewards at the cashier',()=>{
  it('finds one line of the reward service it can act on',()=>{
    const lines=[line('a',9,{Dis:10}),line('b',9),line('c',22)];
    expect(findServiceRewardLine(lines,9,'DISCOUNT_PERCENT')?.id).toBe('b');
    expect(findServiceRewardLine(lines,9,'FREE_SERVICE')?.id).toBe('a');
    expect(findServiceRewardLine([line('x',9,{Qty:2})],9,'DISCOUNT_PERCENT')).toBeUndefined();
    expect(findServiceRewardLine([line('x',9,{SPrice:0})],9,'FREE_SERVICE')).toBeUndefined();
    expect(findServiceRewardLine([line('x',9,{Dis:100})],9,'FREE_SERVICE')).toBeUndefined();
    expect(findServiceRewardLine([line('x',9,{DisVal:20})],9,'DISCOUNT_PERCENT')).toBeUndefined();
  });
  it('blocks a discount voucher until its service is on the invoice with no other discount',()=>{
    expect(serviceRewardBlockedReason(v('DISCOUNT_PERCENT',9,50),[line('a',9)],true)).toBeNull();
    expect(serviceRewardBlockedReason(v('DISCOUNT_PERCENT',9,50),[line('a',22)],true)).toMatch(/ضيف الخدمة/);
    expect(serviceRewardBlockedReason(v('DISCOUNT_PERCENT',9,50),[line('a',9,{Dis:10})],true)).toMatch(/عليها خصم/);
    expect(serviceRewardBlockedReason(v('DISCOUNT_PERCENT',9,150),[line('a',9)],true)).toMatch(/نسبة الخصم/);
  });
  it('keeps legacy discount vouchers as they were while service discounts are off',()=>{
    expect(serviceRewardBlockedReason(v('DISCOUNT_PERCENT',9,50),[],false)).toBeNull();
    expect(serviceRewardBlockedReason(v('DISCOUNT_PERCENT',null,20),[],true)).toBeNull();
    expect(serviceRewardBlockedReason(v('DISCOUNT_AMOUNT',null,50),[],true)).toBeNull();
  });
  it('still needs the free service on the invoice',()=>{
    expect(serviceRewardBlockedReason(v('FREE_SERVICE',39),[line('a',39)],false)).toBeNull();
    expect(serviceRewardBlockedReason(v('FREE_SERVICE',39),[line('a',22)],false)).toMatch(/ضيف الخدمة/);
    expect(serviceRewardBlockedReason(v('FREE_SERVICE',null),[line('a',39)],true)).toMatch(/مش مربوطة/);
    expect(serviceRewardBlockedReason(v('FREE_SERVICE',39),[line('a',39,{Dis:100})],true)).toMatch(/مجانية بالفعل/);
  });
});
