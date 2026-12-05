import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PRODUCT_TOURS, resolveProductTour, nextTourIndex } from '../onboarding/productTour';

const eligible={pathname:'/income/pos',tenantCode:'DRVO_012345ABCD',industry:'salon',subscribed:true,admin:true,partnerOnly:false,installed:['pos'],allowed:true};
describe('interactive product guide',()=>{
  it('requires eligible tenant, role, subscription, app and permission',()=>{
    expect(resolveProductTour(eligible)?.title).toBe('أول فاتورة');
    for(const change of [{tenantCode:'CASHER_BOOT'},{industry:'supermarket'},{subscribed:false},{admin:false},{partnerOnly:true},{installed:[]},{allowed:false},{pathname:'/admin'}]){
      expect(resolveProductTour({...eligible,...change})).toBeNull();
    }
  });
  it('selects only the current route and its actual entitlement',()=>{
    for(const tour of PRODUCT_TOURS){
      expect(resolveProductTour({...eligible,pathname:tour.path,installed:[tour.apps[0]]})).toBe(tour);
      expect(resolveProductTour({...eligible,pathname:tour.path,installed:[]})).toBeNull();
    }
  });
  it('clamps step navigation',()=>{
    expect(nextTourIndex(0,3,-1)).toBe(0);
    expect(nextTourIndex(0,3,1)).toBe(1);
    expect(nextTourIndex(2,3,1)).toBe(2);
    expect(nextTourIndex(0,1,1)).toBe(0);
  });
  it('binds every step to a real UI anchor, including both POS layouts',()=>{
    const files=['src/components/pos/luxury/BarberCarousel.tsx','src/app/income/pos/page.tsx','src/components/pos/mobile/MobileInvoiceBar.tsx','src/app/bookings/page.tsx','src/components/treasury/TreasuryDailyView.tsx','src/app/admin/hr/page.tsx','src/app/reports/monthly/page.tsx'];
    const sources=files.map(path=>readFileSync(path,'utf8'));
    for(const tour of PRODUCT_TOURS)for(const step of tour.steps)expect(sources.some(s=>s.includes('data-drvo-tour="'+step.target+'"'))).toBe(true);
    expect(sources.filter(s=>s.includes('data-drvo-tour="pos-invoice"')).length).toBe(2);
  });
});
