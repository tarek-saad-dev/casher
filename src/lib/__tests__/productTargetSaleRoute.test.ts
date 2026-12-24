import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import genuineSql from 'mssql';
const mocks=vi.hoisted(()=>({
  session:vi.fn(),pool:vi.fn(),idempotency:vi.fn(),replay:vi.fn(),port:vi.fn(),legacy:vi.fn(),
}));
vi.mock('@/lib/db',()=>({getPool:mocks.pool,sql:genuineSql}));
vi.mock('@/lib/session',()=>({getSession:mocks.session}));
vi.mock('@/lib/sales/saleRequestIdempotency.service',()=>({
  createSaleIdempotencyIntent:mocks.idempotency,lookupCommittedSaleReplay:mocks.replay,
  SaleIdempotencyError:class extends Error {},
}));
vi.mock('@/apps/pos/public',()=>({createSale:mocks.port,isPosPortEnabled:()=>true}));
vi.mock('@/lib/sales/legacyRouteSaleCreate',()=>({createSaleLegacyFromRoute:mocks.legacy}));
vi.mock('@/lib/referrals/dynamicPosPreviewContract',()=>({hasUnsupportedDynamicQuote:()=>false}));
vi.mock('@/lib/referrals/programStagingVoucherPilotPolicy',()=>({
  stagingVoucherPilotScopeEnabled:()=>false,stagingCreditSpendPilotEnabled:()=>false,
}));

describe('product seller capture stays unavailable at actual sale route',()=>{
  beforeEach(()=>{
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({TenantId:'da1bbe10-94ab-42b3-88bf-76dd0905b201',ActiveBranchID:7,UserID:1});
  });
  it.each([2,0,-2,2.5,'2',null,2147483648])(
    'rejects supplied seller %s before reserve, replay, DB, or either writer',async seller=>{
      const {POST}=await import('@/app/api/sales/route');
      const req=new NextRequest('http://localhost/api/sales',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({items:[{proId:3,empId:4}],productSellerEmpId:seller})});
      const result=await POST(req);
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({code:'PRODUCT_TARGET_UNAVAILABLE'});
      expect(mocks.idempotency).not.toHaveBeenCalled();
      expect(mocks.replay).not.toHaveBeenCalled();
      expect(mocks.pool).not.toHaveBeenCalled();
      expect(mocks.port).not.toHaveBeenCalled();
      expect(mocks.legacy).not.toHaveBeenCalled();
    });
  it('ordinary request without seller reaches preexisting idempotency gate',async()=>{
    // Stop at the gate rather than touch any external DB or execute a sale.
    mocks.idempotency.mockImplementationOnce(()=>{throw Error('fixture stop');});
    const {POST}=await import('@/app/api/sales/route');
    const req=new NextRequest('http://localhost/api/sales',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({items:[{proId:3,empId:4}]})});
    await POST(req);
    expect(mocks.idempotency).toHaveBeenCalledOnce();
    expect(mocks.pool).not.toHaveBeenCalled();
    expect(mocks.port).not.toHaveBeenCalled();
    expect(mocks.legacy).not.toHaveBeenCalled();
  });
});
