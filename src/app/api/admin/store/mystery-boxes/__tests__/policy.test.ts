import { describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({owner:vi.fn()}));
vi.mock('@/platform/tenant/legacyBootstrapSeam',()=>({resolveLegacyBootstrapTenantId:mocks.owner}));
import { validateNewBox, requireMysteryBoxOwner } from '../policy';
const owner='413d433e-f36b-1410-8820-009ec495c7e1', foreign='513d433e-f36b-1410-8820-009ec495c7e2';
const payload={code:'BOX-TEST',nameAr:'صندوق',nameEn:'Box',priceCoins:20,isActive:true,stockQuantity:10,unlimitedStock:false,rewards:[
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
  it('supplies non-null descriptions and rejects invalid descriptions',()=>{
    expect(validateNewBox(payload)).toMatchObject({descriptionAr:'',descriptionEn:''});
    expect(validateNewBox({...payload,descriptionAr:'وصف',descriptionEn:'Details'})).toMatchObject({descriptionAr:'وصف',descriptionEn:'Details'});
    expect(validateNewBox({...payload,descriptionAr:null})).toBeNull();
    expect(validateNewBox({...payload,descriptionEn:'x'.repeat(501)})).toBeNull();
  });
  it('requires positive limited stock or explicit unlimited stock for active boxes',()=>{
    for(const stockQuantity of [undefined,0,-1,1.5,2147483648]) expect(validateNewBox({...payload,stockQuantity})).toBeNull();
    expect(validateNewBox({...payload,stockQuantity:0,isActive:false})).toMatchObject({stockQuantity:0,unlimitedStock:false,isActive:false});
    expect(validateNewBox({...payload,stockQuantity:0,unlimitedStock:true})).toMatchObject({stockQuantity:0,unlimitedStock:true});
    expect(validateNewBox({...payload,unlimitedStock:true})).toBeNull();
    expect(validateNewBox({...payload,unlimitedStock:'true'})).toBeNull();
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
