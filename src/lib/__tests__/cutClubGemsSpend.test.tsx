// @vitest-environment happy-dom
import {cleanup,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({query:vi.fn()}));
vi.mock('@/lib/db',()=>{
  const request=()=>{const r={input:()=>r,query:mocks.query};return r;};
  return {getPool:async()=>({request}),sql:{UniqueIdentifier:'uid',Int:'int'}};
});
import {readClientGems,type LoyaltyTierRow} from '@/lib/cut-club/gems';
import PosCutClubGems,{parsePosGems} from '@/components/pos/PosCutClubGems';
const TIERS:LoyaltyTierRow[]=[
  {TierID:5,TierCode:'GUEST',TierNameAr:'ضيف',TierNameEn:'Guest',SortOrder:1,MinLifetimePoints:0},
  {TierID:6,TierCode:'SILVER',TierNameAr:'فضي',TierNameEn:'Silver',SortOrder:2,MinLifetimePoints:1000},
];
const TENANT='11111111-1111-1111-1111-111111111111';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
beforeEach(()=>mocks.query.mockReset());

describe('spending gems (rewards v2)',()=>{
  it('keeps the tier on gems earned while showing gems left after spending',async()=>{
    mocks.query.mockResolvedValue({recordsets:[
      [{ClientID:9,TierID:5,Gems:3}],TIERS,
      [{ClaimID:31,OccurredAt:new Date('2026-12-20T10:00:00Z')}],
      [{Spent:2}],
      [{GemsCharged:2,CreatedAtUtc:new Date('2026-12-22T10:00:00Z'),NameAr:'شعر ودقن'}],
    ]});
    const g=await readClientGems({tenantId:TENANT,clientId:9,pricingV2:true});
    expect(g).toMatchObject({gems:3,gemsSpent:2,gemsAvailable:1,gemTier:'SILVER',effectiveTierName:'فضي'});
    expect(g!.history[0]).toMatchObject({gemsDelta:-2,title:'مكافأة: شعر ودقن'});
    expect(g!.history[1]).toMatchObject({id:'REF-31',gemsDelta:1});
    const text=String(mocks.query.mock.calls[0][0]);
    expect(text).toMatch(/SUM\(CAST\(c\.GemsCharged AS BIGINT\)\)/);
    expect(text).toMatch(/i\.Status<>N'CANCELLED'/);
    expect(text).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE)\b/);
  });
  it('reads no spend columns while v2 is off',async()=>{
    mocks.query.mockResolvedValue({recordsets:[[{ClientID:9,TierID:5,Gems:1}],TIERS,[]]});
    const g=await readClientGems({tenantId:TENANT,clientId:9,pricingV2:false});
    expect(g).not.toHaveProperty('gemsAvailable');
    expect(String(mocks.query.mock.calls[0][0])).not.toMatch(/GemsCharged/);
  });
  it('shows the cashier the gems left to spend and refuses numbers that do not add up',async()=>{
    const body={ok:true,clientId:45,gems:4,gemTier:'SILVER',gemTierName:'فضي',nextTier:{code:'GOLD',name:'ذهبي',gemsNeeded:6},
      currentTierName:'ضيف',effectiveTierName:'فضي',raisedByGems:true,history:[],gemsSpent:3,gemsAvailable:1};
    expect(parsePosGems({...body,gemsAvailable:2},45)).toBeNull();
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,status:200,json:()=>Promise.resolve(body)}));
    render(<PosCutClubGems clientId={45}/>);
    await waitFor(()=>expect(screen.getByTestId('pos-cut-club-gems-available')).toHaveTextContent('1'));
    expect(screen.getByTestId('pos-cut-club-gems-count')).toHaveTextContent('4');
  });
});
