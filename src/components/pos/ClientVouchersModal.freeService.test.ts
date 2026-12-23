import {describe,expect,it} from 'vitest';
import {freeServiceBlockedReason} from './ClientVouchersModal';
const v=(itemType:string,serviceId:number|null)=>({item:{itemType,serviceId}});
describe('free-service reward at the cashier',()=>{
  it('needs the reward service on the invoice first',()=>{
    expect(freeServiceBlockedReason(v('FREE_SERVICE',39),[39,22])).toBeNull();
    expect(freeServiceBlockedReason(v('FREE_SERVICE',39),[22])).toMatch(/ضيف الخدمة/);
    expect(freeServiceBlockedReason(v('FREE_SERVICE',null),[39])).toMatch(/مش مربوطة/);
  });
  it('leaves other voucher kinds and callers without a cart alone',()=>{
    expect(freeServiceBlockedReason(v('DISCOUNT_PERCENT',null),[])).toBeNull();
    expect(freeServiceBlockedReason(v('FREE_SERVICE',39))).toBeNull();
  });
});
