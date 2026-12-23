// @vitest-environment happy-dom
import {cleanup,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({query:vi.fn(),inputs:[] as unknown[]}));
vi.mock('@/lib/db',()=>{
  const request=()=>{const r={input:(...a:unknown[])=>{mocks.inputs.push(a);return r;},query:mocks.query};return r;};
  return {getPool:async()=>({request}),sql:{UniqueIdentifier:'uid',Int:'int'}};
});
import {gemTierFor,nextGemTier,resolveTiers,readClientGems,cutClubGemsEnabled,type LoyaltyTierRow} from '@/lib/cut-club/gems';
import PosCutClubGems,{parsePosGems} from '@/components/pos/PosCutClubGems';

const TIERS:LoyaltyTierRow[]=[
  {TierID:7,TierCode:'GOLD',TierNameAr:'ذهبي',TierNameEn:'Gold',SortOrder:3,MinLifetimePoints:3000},
  {TierID:5,TierCode:'GUEST',TierNameAr:'ضيف',TierNameEn:'Guest',SortOrder:1,MinLifetimePoints:0},
  {TierID:6,TierCode:'SILVER',TierNameAr:'فضي',TierNameEn:'Silver',SortOrder:2,MinLifetimePoints:1000},
];
const TENANT='11111111-1111-1111-1111-111111111111';
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.unstubAllEnvs();});
beforeEach(()=>{mocks.query.mockReset();mocks.inputs.length=0;});

describe('gem tiers (owner design: Silver at 3 gems, Gold at 10)',()=>{
  it('maps gem counts to tiers at the exact thresholds',()=>{
    expect([0,2,3,9,10,40].map(gemTierFor)).toEqual(['GUEST','GUEST','SILVER','SILVER','GOLD','GOLD']);
    expect(nextGemTier(0)).toEqual({code:'SILVER',gemsNeeded:3});
    expect(nextGemTier(4)).toEqual({code:'GOLD',gemsNeeded:6});
    expect(nextGemTier(10)).toBeNull();
  });
  it('raises a Guest with 3 gems to Silver and names it from the tier table',()=>{
    const t=resolveTiers(TIERS,5,3);
    expect(t).toMatchObject({gemTier:'SILVER',gemTierName:'فضي',effectiveTierName:'فضي',raisedByGems:true,currentTierName:'ضيف',nextTier:{code:'GOLD',name:'ذهبي',gemsNeeded:7}});
  });
  it('never lowers a customer who already has a higher tier from coins',()=>{
    expect(resolveTiers(TIERS,7,0)).toMatchObject({gemTier:'GUEST',effectiveTierName:'ذهبي',raisedByGems:false});
    expect(resolveTiers(TIERS,7,4)).toMatchObject({gemTier:'SILVER',effectiveTierName:'ذهبي',raisedByGems:false});
    expect(resolveTiers(TIERS,6,3)).toMatchObject({effectiveTierName:'فضي',raisedByGems:false});
  });
  it('leaves the tier alone when the tier table has no Silver or Gold row to raise to',()=>{
    const only=[TIERS[1]];
    expect(resolveTiers(only,5,12)).toMatchObject({gemTier:'GOLD',gemTierName:'Gold',effectiveTierName:'ضيف',raisedByGems:false});
  });
  it('matches tiers by English name when codes differ, and handles a customer with no loyalty row',()=>{
    const named=TIERS.map(t=>({...t,TierCode:'T'+t.TierID}));
    expect(resolveTiers(named,null,10)).toMatchObject({effectiveTierName:'ذهبي',raisedByGems:true,currentTierName:null});
    expect(resolveTiers(named,null,0)).toMatchObject({effectiveTierName:null,raisedByGems:false});
  });
  it('is off unless CUT_CLUB_GEMS_ENABLED is exactly true',()=>{
    vi.stubEnv('CUT_CLUB_GEMS_ENABLED','');expect(cutClubGemsEnabled()).toBe(false);
    vi.stubEnv('CUT_CLUB_GEMS_ENABLED','1');expect(cutClubGemsEnabled()).toBe(false);
    vi.stubEnv('CUT_CLUB_GEMS_ENABLED','true');expect(cutClubGemsEnabled()).toBe(true);
  });
});

describe('reading gems from paid referrals',()=>{
  it('counts only APPLIED claims of this tenant and customer and lists them newest first',async()=>{
    mocks.query.mockResolvedValue({recordsets:[
      [{ClientID:9,TierID:5,Gems:3}],TIERS,
      [{ClaimID:31,OccurredAt:new Date('2026-12-22T10:00:00Z')},{ClaimID:12,OccurredAt:new Date('2026-12-01T10:00:00Z')}],
    ]});
    const g=await readClientGems({tenantId:TENANT,clientId:9});
    expect(g).toMatchObject({gems:3,gemTier:'SILVER',effectiveTierName:'فضي',raisedByGems:true});
    expect(g!.history).toEqual([
      {id:'REF-31',title:expect.any(String),occurredAt:'2026-12-22T10:00:00.000Z',gemsDelta:1},
      {id:'REF-12',title:expect.any(String),occurredAt:'2026-12-01T10:00:00.000Z',gemsDelta:1},
    ]);
    const sqlText=String(mocks.query.mock.calls[0][0]);
    expect(sqlText).toMatch(/x\.Status=N'APPLIED'/);
    expect(sqlText).toMatch(/x\.TenantId=@tenant AND x\.ReferrerClientID=@client/);
    expect(sqlText).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE)\b/);
    expect(mocks.inputs).toContainEqual(['tenant','uid',TENANT]);
  });
  it('returns null for an unknown customer and refuses an inconsistent record',async()=>{
    mocks.query.mockResolvedValueOnce({recordsets:[[],TIERS,[]]});
    expect(await readClientGems({tenantId:TENANT,clientId:9})).toBeNull();
    mocks.query.mockResolvedValueOnce({recordsets:[[{ClientID:9,TierID:5,Gems:1},{ClientID:9,TierID:6,Gems:1}],TIERS,[]]});
    await expect(readClientGems({tenantId:TENANT,clientId:9})).rejects.toThrow('GEM_RECORD_INCONSISTENT');
  });
});

describe('cashier panel',()=>{
  const body={ok:true,clientId:45,gems:4,gemTier:'SILVER',gemTierName:'فضي',nextTier:{code:'GOLD',name:'ذهبي',gemsNeeded:6},
    currentTierName:'ضيف',effectiveTierName:'فضي',raisedByGems:true,history:[]};
  const stub=(b:unknown,status=200)=>{const f=vi.fn().mockResolvedValue({ok:status<300,status,json:()=>Promise.resolve(b)});vi.stubGlobal('fetch',f);return f;};
  it('shows gems, tier and what is left to the next tier for the selected customer',async()=>{
    const f=stub(body);
    render(<PosCutClubGems clientId={45}/>);
    await waitFor(()=>expect(screen.getByTestId('pos-cut-club-gems-count')).toHaveTextContent('4'));
    expect(screen.getByTestId('pos-cut-club-gems-tier')).toHaveTextContent('فضي');
    expect(screen.getByTestId('pos-cut-club-gems-next')).toHaveTextContent('فاضل 6 جواهر على ذهبي');
    expect(f.mock.calls[0][0]).toBe('/api/pos/cut-club/gems?clientId=45');
  });
  it('shows nothing while switched off',async()=>{
    stub({ok:false,code:'GEMS_NOT_READY'},503);
    const {container}=render(<PosCutClubGems clientId={45}/>);
    await waitFor(()=>expect(container).toBeEmptyDOMElement());
  });
  it('rejects a response for another customer or with a bad count',()=>{
    expect(parsePosGems({...body,clientId:46},45)).toBeNull();
    expect(parsePosGems({...body,gems:-1},45)).toBeNull();
    expect(parsePosGems({...body,nextTier:null},45)).toMatchObject({nextTier:null});
  });
});
