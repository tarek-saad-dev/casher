import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const fake=vi.hoisted(()=>({totals:vi.fn(),begin:vi.fn(),commit:vi.fn(),rollback:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({
  getPool:async()=>({}),
  sql:{ISOLATION_LEVEL:{READ_COMMITTED:2},Transaction:class{begin=fake.begin;commit=fake.commit;rollback=fake.rollback;}},
}));
vi.mock('@/lib/referrals/programCreditBalanceRead',()=>({readReferralCreditTotals:fake.totals}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:vi.fn()}));
vi.mock('@/lib/booking/publicBookingReader',()=>({listPublicUpcomingBookings:vi.fn()}));
import {loadReferralCreditMinor} from '@/lib/cut-club/memberWalletRead';
const T='413d433e-f36b-1410-8820-009ec495c7e1';
describe('website wallet referral credit',()=>{
  beforeEach(()=>{for(const f of Object.values(fake))f.mockReset();fake.rollback.mockResolvedValue(undefined);});
  afterEach(()=>{delete process.env.CUT_CLUB_WALLET_REFERRAL_CREDIT_ENABLED;});
  it('reads nothing while switched off',async()=>{
    expect(await loadReferralCreditMinor(T,5)).toBeNull();
    expect(fake.totals).not.toHaveBeenCalled();
  });
  it('returns the unspent credit from the cashier ledger and commits',async()=>{
    process.env.CUT_CLUB_WALLET_REFERRAL_CREDIT_ENABLED='true';
    fake.totals.mockResolvedValueOnce({earnedMinor:10000,spentMinor:5000,availableMinor:5000});
    expect(await loadReferralCreditMinor(T,5)).toBe(5000);
    expect(fake.totals).toHaveBeenCalledWith(expect.anything(),T,5);
    expect(fake.commit).toHaveBeenCalled();
  });
  it('shows "not available" rather than failing the wallet when the ledger cannot be read',async()=>{
    process.env.CUT_CLUB_WALLET_REFERRAL_CREDIT_ENABLED='true';
    fake.totals.mockRejectedValueOnce(Object.assign(Error('CREDIT_LEDGER_INVALID'),{code:'CREDIT_LEDGER_INVALID'}));
    expect(await loadReferralCreditMinor(T,5)).toBeNull();
    expect(fake.rollback).toHaveBeenCalled();
  });
});
