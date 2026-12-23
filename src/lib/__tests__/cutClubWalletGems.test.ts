import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const fake=vi.hoisted(()=>({query:vi.fn(),session:vi.fn(),gems:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>{
  const request=()=>{const r={input:()=>r,query:fake.query};return r;};
  return {getPool:async()=>({request}),sql:{UniqueIdentifier:'u',Int:'i',DateTime2:'d'}};
});
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:fake.session}));
vi.mock('@/lib/booking/publicBookingReader',()=>({listPublicUpcomingBookings:vi.fn().mockResolvedValue({bookings:[]})}));
vi.mock('@/lib/referrals/programCreditBalanceRead',()=>({readReferralCreditTotals:vi.fn()}));
vi.mock('@/lib/cut-club/gems',async(orig)=>({...(await orig<typeof import('@/lib/cut-club/gems')>()),readClientGems:fake.gems}));
import {loadCutClubWallet} from '@/lib/cut-club/memberWalletRead';
const T='413d433e-f36b-1410-8820-009ec495c7e1';
function rows(){
  fake.query.mockImplementation(async(text:string)=>{
    if(text.includes('FROM dbo.TblClient c\n      LEFT JOIN dbo.TblClientLoyalty'))return {recordset:[{ClientID:5,ClientName:'Ali',ClientLoyaltyID:12,PointsBalance:40,TierNameAr:'ضيف',TotalVisits:3}]};
    if(text.includes('TblClientInventory'))return {recordset:[]};
    if(text.includes('TblLoyaltyPointLedger'))return {recordset:[]};
    if(text.includes('CutClubMemberAccount'))return {recordset:[]};
    throw Error('unexpected query');
  });
}
const G={gems:3,gemTier:'SILVER',gemTierName:'فضي',nextTier:{code:'GOLD',name:'ذهبي',gemsNeeded:7},currentTierName:'ضيف',effectiveTierName:'فضي',raisedByGems:true,
  history:[{id:'REF-1',title:'x',occurredAt:'2026-12-22T10:00:00.000Z',gemsDelta:1}]};
describe('website wallet gems',()=>{
  beforeEach(()=>{fake.query.mockReset();fake.gems.mockReset();fake.session.mockResolvedValue({tenantId:T,accountId:T,legacyClientId:5,linkStatus:'ACTIVE'});rows();});
  afterEach(()=>{delete process.env.CUT_CLUB_GEMS_ENABLED;});
  it('sends no gems key and the old tier while switched off',async()=>{
    const w=await loadCutClubWallet('t');
    expect(w).not.toHaveProperty('gems');
    expect(w?.tier).toBe('ضيف');
    expect(fake.gems).not.toHaveBeenCalled();
  });
  it('adds gems and shows the tier the gems reach when switched on',async()=>{
    process.env.CUT_CLUB_GEMS_ENABLED='true';
    fake.gems.mockResolvedValueOnce(G);
    const w=await loadCutClubWallet('t');
    expect(fake.gems).toHaveBeenCalledWith({tenantId:T,clientId:5});
    expect(w?.tier).toBe('فضي');
    expect(w?.gems).toEqual({balance:3,tierCode:'SILVER',tierName:'فضي',nextTier:{code:'GOLD',name:'ذهبي',gemsNeeded:7},history:G.history});
  });
  it('still returns the wallet, without gems, when gems cannot be read',async()=>{
    process.env.CUT_CLUB_GEMS_ENABLED='true';
    fake.gems.mockRejectedValueOnce(Error('GEM_RECORD_INCONSISTENT'));
    const w=await loadCutClubWallet('t');
    expect(w).not.toHaveProperty('gems');
    expect(w?.tier).toBe('ضيف');
    expect(w?.coins).toBe(40);
  });
});
