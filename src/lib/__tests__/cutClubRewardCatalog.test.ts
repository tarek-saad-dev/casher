import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const stub=vi.hoisted(()=>({
  session:vi.fn(),scope:vi.fn(),branch:vi.fn(),projection:vi.fn(),begin:vi.fn(),commit:vi.fn(),rollback:vi.fn(),queryFailure:false,queries:[] as Array<{sql:string;params:Record<string,unknown>;tx:unknown}>,
  balance:[{PointsBalance:250}] as Array<{PointsBalance:number|null}>,
  rewards:[
    {ItemID:15,NameAr:'ماسك وجه',NameEn:'Face Mask',DescriptionAr:'ماسك',
      PriceCoins:90,ServiceID:null,StockQuantity:4,UnlimitedStock:false,ExpiresAfterDays:30,ActiveTenantServiceCount:0},
    {ItemID:16,NameAr:'حمام زيت',NameEn:'Oil Bath',DescriptionAr:'',
      PriceCoins:400,ServiceID:22,StockQuantity:0,UnlimitedStock:false,ExpiresAfterDays:null,ActiveTenantServiceCount:1},
  ] as any[],
}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:stub.session}));
vi.mock('@/lib/cut-club/stagingRewardScope',()=>({approvedStageRewardScope:stub.scope,verifyStageRewardOwnerBranch:stub.branch}));
vi.mock('@/lib/cut-club/stagingRewardSqlPort',()=>({readStageRewardProjection:stub.projection}));
vi.mock('@/lib/db',()=>({
  sql:{UniqueIdentifier:'uuid',Int:'int',ISOLATION_LEVEL:{SERIALIZABLE:4},
    Transaction:class {begin=stub.begin;commit=stub.commit;rollback=stub.rollback;},
    Request:class {
      params:Record<string,unknown>={};
      constructor(private tx:unknown){}
      input(k:string,_t:unknown,v:unknown){this.params[k]=v;return this;}
      async query(s:string){
        stub.queries.push({sql:s,params:{...this.params},tx:this.tx});
        if(stub.queryFailure)throw Error('SQL_UNAVAILABLE');
        if(s.includes('FROM dbo.TblLoyaltyStoreItem'))return {recordset:stub.rewards};
        if(s.includes('FROM dbo.TblClient c'))return {recordset:stub.balance};
        throw Error('Unexpected query');
      }
    }},
  getPool:async()=>({}),
}));
import {parseMemberRewardCatalogResponse,parseStageMemberRewardCatalogResponse} from '@/lib/cut-club/memberRewardReadContract';
import {loadMemberRewardCatalog} from '@/lib/cut-club/memberRewardsRead';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
describe('CUT CLUB verified-session Rewards read model',()=>{
  beforeEach(()=>{
    for(const flag of ['CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED','CUT_CLUB_STAGING_REWARD_INTENT_ENABLED','CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED','POS_SALE_IDEMPOTENCY_ENABLED'])vi.stubEnv(flag,'false');
    stub.scope.mockReset();stub.branch.mockReset();stub.projection.mockReset();
    stub.session.mockReset();stub.begin.mockReset().mockResolvedValue(undefined);stub.commit.mockReset().mockResolvedValue(undefined);stub.rollback.mockReset().mockResolvedValue(undefined);stub.queryFailure=false;stub.queries.length=0;stub.balance=[{PointsBalance:250}];
    stub.session.mockResolvedValue({tenantId:tenant,legacyClientId:7,linkStatus:'ACTIVE'});
  });
  afterEach(()=>vi.unstubAllEnvs());
  it('requires existing flags and branch approval, commits before projecting fresh catalog on the stage transaction',async()=>{
    const original=stub.rewards;
    const identity={tenantId:tenant,legacyClientId:7,linkStatus:'ACTIVE',accountId:'11111111-1111-4111-8111-111111111111'};
    try{
      stub.rewards=[{...original[0],ServiceID:39,ActiveTenantServiceCount:1},original[1]];
      stub.session.mockResolvedValue(identity);
      stub.scope.mockReturnValue({tenant,branchId:1});stub.branch.mockResolvedValue(true);
      expect((await loadMemberRewardCatalog('valid'))?.purchaseEnabled).toBe(false);
      expect(stub.projection).not.toHaveBeenCalled();
      for(const flag of ['CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED','CUT_CLUB_STAGING_REWARD_INTENT_ENABLED','CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED','POS_SALE_IDEMPOTENCY_ENABLED'])vi.stubEnv(flag,'true');
      vi.stubEnv('CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON','[]');
      expect((await loadMemberRewardCatalog('valid'))?.purchaseEnabled).toBe(false);
      expect(stub.projection).not.toHaveBeenCalled();
      vi.stubEnv('CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON',JSON.stringify([tenant+':1']));
      const stageTx={fixture:'stage-transaction'};
      stub.projection.mockImplementation(async(_db,_owner,_token,project)=>{
        expect(stub.commit).toHaveBeenCalledTimes(3);
        return project(stageTx,{balance:250,eligibleItems:[{id:15,priceCoins:90}]});
      });
      expect(await loadMemberRewardCatalog('valid')).toMatchObject({purchaseEnabled:true,items:[{purchaseAvailable:true},{purchaseAvailable:false}]});
      expect(stub.session.mock.calls.at(-1)?.[1]).toBe(stageTx);
      expect(stub.queries.slice(-2).every(q=>q.tx===stageTx)).toBe(true);
      expect(stub.branch.mock.calls.at(-1)?.[2]).toBe(stageTx);
      stub.projection.mockResolvedValueOnce(null);
      expect((await loadMemberRewardCatalog('valid'))?.purchaseEnabled).toBe(false);
      stub.projection.mockRejectedValueOnce(Error('unavailable'));
      expect((await loadMemberRewardCatalog('valid'))?.purchaseEnabled).toBe(false);
    }finally{stub.rewards=original;}
  });
  it('does not return an old balance if staging authorization fails and the session is revoked',async()=>{
    const identity={tenantId:tenant,legacyClientId:7,linkStatus:'ACTIVE',accountId:'11111111-1111-4111-8111-111111111111'};
    stub.session.mockResolvedValueOnce(identity).mockResolvedValueOnce(null);
    stub.scope.mockReturnValue({tenant,branchId:1});
    stub.projection.mockResolvedValueOnce(null);
    for(const flag of ['CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED','CUT_CLUB_STAGING_REWARD_INTENT_ENABLED','CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED','POS_SALE_IDEMPOTENCY_ENABLED'])vi.stubEnv(flag,'true');
    vi.stubEnv('CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON',JSON.stringify([tenant+':1']));
    expect(await loadMemberRewardCatalog('valid')).toBeNull();
  });
  it('never queries catalog or balance for absent or forbidden status-only session',async()=>{
    stub.session.mockResolvedValueOnce(null);
    expect(await loadMemberRewardCatalog('invalid')).toBeNull();
    stub.session.mockResolvedValueOnce({tenantId:tenant,linkStatus:'SUSPENDED',legacyClientId:null});
    expect(await loadMemberRewardCatalog('valid')).toBeNull();
    expect(stub.queries).toHaveLength(0);
    expect(stub.commit).toHaveBeenCalledTimes(2);
  });
  it('lists approved global active service rewards without financial mutations',async()=>{
    const result=await loadMemberRewardCatalog('valid');
    expect(result).toMatchObject({balance:250,purchaseEnabled:false});
    expect(result?.items).toMatchObject([
      {id:15,priceCoins:90,canAfford:true,serviceMappingReady:false,purchaseAvailable:false,stockState:'available'},
      {id:16,priceCoins:400,canAfford:false,serviceMappingReady:true,purchaseAvailable:false,stockState:'out_of_stock'},
    ]);
    expect(stub.queries[0].params).toMatchObject({tenant,clientId:7});
    expect(stub.queries[0].sql).toContain('c.TenantId=@tenant');
    expect(stub.queries[1].sql).toContain('SalonID IS NULL');
    expect(stub.queries[1].sql).toContain('ItemID IN (15,16,17,18)');
    expect(stub.queries[1].params).toEqual({tenant});
    expect(stub.queries[1].sql).toContain('p.TenantId=@tenant');
    expect(stub.queries[1].sql).toContain('p.isDeleted=0');
    expect(stub.queries[1].sql).toContain("p.ProType=N'serv'");
    const tx=stub.session.mock.calls[0][1];expect(tx).toBeDefined();
    expect(stub.queries.every(q=>q.tx===tx)).toBe(true);
    expect(stub.begin).toHaveBeenCalledWith(4);expect(stub.commit).toHaveBeenCalledTimes(1);
    // Match SQL statement keywords, not identifiers such as p.isDeleted.
    expect(stub.queries.every(q=>/^\s*SELECT\b/i.test(q.sql))).toBe(true);
    expect(stub.queries.some(q=>/\b(?:INSERT|UPDATE|DELETE|MERGE|EXEC(?:UTE)?|TRUNCATE|ALTER|DROP|CREATE|INTO)\b/i.test(q.sql))).toBe(false);
    expect(JSON.stringify(result)).not.toContain('ClientID');
  });
  it('unlinked/review members can see real catalog but never inherit someone else’s coins',async()=>{
    stub.session.mockResolvedValueOnce({tenantId:tenant,legacyClientId:null,linkStatus:'REVIEW_REQUIRED'});
    const result=await loadMemberRewardCatalog('valid');
    expect(result?.balance).toBeNull();
    expect(result?.items[0].canAfford).toBeNull();
    expect(stub.queries).toHaveLength(1);
  });
  it('does not advertise a matching ServiceID as ready when inactive, absent, wrong-tenant or ambiguous',async()=>{
    const original=stub.rewards;
    try{
      for(const count of [0,2]){
        stub.rewards=[{...original[1],ActiveTenantServiceCount:count}];
        const catalog=await loadMemberRewardCatalog('valid');
        expect(catalog?.items[0]).toMatchObject({serviceId:null,serviceMappingReady:false,purchaseAvailable:false});
      }
      stub.rewards=[{...original[1],ServiceID:39,ActiveTenantServiceCount:1}];
      expect((await loadMemberRewardCatalog('valid'))?.items[0]).toMatchObject({serviceId:null,serviceMappingReady:false,purchaseAvailable:false});
    }finally{stub.rewards=original;}
  });
  it('rolls back on session or catalog SQL failure without returning partial balances',async()=>{
    stub.session.mockRejectedValueOnce(Error('SESSION_READ_FAILED'));
    await expect(loadMemberRewardCatalog('valid')).rejects.toThrow('SESSION_READ_FAILED');
    expect(stub.queries).toHaveLength(0);
    stub.queryFailure=true;
    await expect(loadMemberRewardCatalog('valid')).rejects.toThrow('SQL_UNAVAILABLE');
    expect(stub.rollback).toHaveBeenCalledTimes(2);
    expect(stub.commit).not.toHaveBeenCalled();
  });
  it('fails wallet balance closed when multiple active loyalty records exist',async()=>{
    stub.balance=[{PointsBalance:250},{PointsBalance:500}];
    const result=await loadMemberRewardCatalog('valid');
    expect(result?.balance).toBeNull();
  });
});

describe('portable member catalog read contract',()=>{
 const item={id:17,nameAr:'عناية',nameEn:'Skin Care',description:'',priceCoins:80,serviceId:11,stockState:'available',expiresAfterDays:30,canAfford:true,serviceMappingReady:true,purchaseAvailable:false};
 const valid={ok:true,balance:85.25,purchaseEnabled:false,items:[item]};
 it('keeps approved service and strips unrecognized metadata',()=>expect(parseMemberRewardCatalogResponse({...valid,items:[{...item,tenantId:'not for client'}]})).toEqual(valid));
 it('keeps the staging decoder separate and rejects contradictory eligibility',()=>{
  const stage={...valid,purchaseEnabled:true,items:[{...item,purchaseAvailable:true}]};
  expect(()=>parseMemberRewardCatalogResponse(stage)).toThrow();
  expect(parseStageMemberRewardCatalogResponse(stage)).toEqual(stage);
  for(const invalid of [{...stage,balance:null},{...stage,purchaseEnabled:false},
   {...stage,items:[{...stage.items[0],stockState:'out_of_stock'}]},
   {...stage,items:[{...stage.items[0],priceCoins:0}]},
   {...stage,items:[{...stage.items[0],serviceMappingReady:false,serviceId:null}]}]){
    expect(()=>parseStageMemberRewardCatalogResponse(invalid)).toThrow();
  }
 });
 it('keeps unknown balance distinct from zero',()=>{
  expect(parseMemberRewardCatalogResponse({...valid,balance:null,items:[{...item,canAfford:null}]}).balance).toBeNull();
  expect(()=>parseMemberRewardCatalogResponse({...valid,balance:null})).toThrow();
 });
 it.each([{...valid,purchaseEnabled:true},{...valid,items:[{...item,purchaseAvailable:true}]},
  {...valid,items:[{...item,serviceId:9}]},{...valid,items:[{...item,id:19}]},
  {...valid,items:[{...item,canAfford:false}]},{...valid,items:[item,item]},
  {...valid,items:[{...item,priceCoins:80.001}]},{...valid,items:[{...item,serviceMappingReady:false}]}])('rejects inconsistent catalog payload %#',x=>expect(()=>parseMemberRewardCatalogResponse(x)).toThrow());
});
