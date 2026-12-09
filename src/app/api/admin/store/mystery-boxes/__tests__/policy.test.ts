import { describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({owner:vi.fn()}));
vi.mock('@/platform/tenant/legacyBootstrapSeam',()=>({resolveLegacyBootstrapTenantId:mocks.owner}));
import { validateNewBox, requireMysteryBoxOwner } from '../policy';
const owner='413d433e-f36b-1410-8820-009ec495c7e1', foreign='513d433e-f36b-1410-8820-009ec495c7e2';
const payload={code:'BOX-TEST',nameAr:'صندوق',nameEn:'Box',priceCoins:20,isActive:true,rewards:[
  {nameAr:'أ',nameEn:'A',rewardValue:50,probabilityWeight:40},
  {nameAr:'ب',nameEn:'B',rewardValue:100,probabilityWeight:60},
]};
describe('mystery box policy',()=>{
  it('accepts current UI coin-only 100% payload',()=>expect(validateNewBox(payload)?.rewards).toHaveLength(2));
  it('rejects fractional, negative and out-of-range probabilities or wrong total',()=>{
    for(const weight of [0,-1,40.5,101,30])
      expect(validateNewBox({...payload,rewards:[{...payload.rewards[0],probabilityWeight:weight},payload.rewards[1]]})).toBeNull();
  });
  it('rejects linked rewards, unknown ownership fields and empty reward list',()=>{
    expect(validateNewBox({...payload,rewards:[{...payload.rewards[0],rewardType:'STORE_ITEM'},payload.rewards[1]]})).toBeNull();
    expect(validateNewBox({...payload,salonId:42})).toBeNull();
    expect(validateNewBox({...payload,rewards:[]})).toBeNull();
  });
  it('denies a second tenant and permits only the resolved owner',async()=>{
    mocks.owner.mockResolvedValue(owner);
    expect(await requireMysteryBoxOwner(owner)).toBeNull();
    expect((await requireMysteryBoxOwner(foreign))?.status).toBe(404);
  });
  it('fails closed when ownership resolution fails',async()=>{
    mocks.owner.mockRejectedValue(Error('unavailable'));
    expect((await requireMysteryBoxOwner(owner))?.status).toBe(503);
  });
});
