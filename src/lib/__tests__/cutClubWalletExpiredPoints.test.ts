import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const fake=vi.hoisted(()=>({query:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>{
  const req={input(){return req;},query:fake.query};
  return {getPool:async()=>({request:()=>req}),sql:{UniqueIdentifier:'uid',Int:'int'}};
});
vi.mock('@/lib/referrals/programCreditBalanceRead',()=>({readReferralCreditTotals:vi.fn()}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:vi.fn()}));
vi.mock('@/lib/booking/publicBookingReader',()=>({listPublicUpcomingBookings:vi.fn()}));
import {loadExpiredCoins} from '@/lib/cut-club/memberWalletRead';
const T='413d433e-f36b-1410-8820-009ec495c7e1';
describe('website wallet expired points',()=>{
  beforeEach(()=>{fake.query.mockReset();});
  afterEach(()=>{delete process.env.CUT_CLUB_WALLET_EXPIRED_POINTS_ENABLED;});
  it('reads nothing while switched off',async()=>{
    expect(await loadExpiredCoins(T,5,9)).toBeNull();
    expect(fake.query).not.toHaveBeenCalled();
  });
  it('returns the expired total as a positive number from POINTS_EXPIRED rows only',async()=>{
    process.env.CUT_CLUB_WALLET_EXPIRED_POINTS_ENABLED='true';
    fake.query.mockResolvedValueOnce({recordset:[{Expired:265}]});
    expect(await loadExpiredCoins(T,5,9)).toBe(265);
    expect(String(fake.query.mock.calls[0]?.[0])).toContain("MovementType='POINTS_EXPIRED'");
  });
  it('gives 0 when nothing expired and null when the ledger cannot be read',async()=>{
    process.env.CUT_CLUB_WALLET_EXPIRED_POINTS_ENABLED='true';
    fake.query.mockResolvedValueOnce({recordset:[{Expired:null}]});
    expect(await loadExpiredCoins(T,5,9)).toBe(0);
    fake.query.mockRejectedValueOnce(Error('down'));
    expect(await loadExpiredCoins(T,5,9)).toBeNull();
    expect(await loadExpiredCoins(T,5,null)).toBeNull();
  });
});
