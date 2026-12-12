import {beforeEach,describe,expect,it,vi} from 'vitest';
import type {Transaction} from 'mssql';
const stub=vi.hoisted(()=>({query:vi.fn(),credit:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({sql:{UniqueIdentifier:'uuid',Int:'int',Request:class{
 input(){return this;}
 query=stub.query;
}}}));
vi.mock('@/lib/referrals/programCreditBalanceRead',()=>({readReferralCreditTotals:stub.credit}));
import {readOwnedUnifiedRewards} from '@/lib/referrals/programUnifiedRewardsRead';

const tx={} as Transaction;
const identity={tenantId:'12345678-1234-1234-1234-123456789abc',clientId:7};
describe('unified rewards SQL result shape',()=>{
 beforeEach(()=>{
  vi.resetAllMocks();
  stub.query.mockResolvedValueOnce({recordset:[{ClientID:7}]});
  stub.credit.mockResolvedValue({availableMinor:0,earnedMinor:0,spentMinor:0});
 });
 it.each([
  {name:'named result sets',recordsets:{wallet:[],vouchers:[]}},
  {name:'missing result sets',recordsets:undefined},
  {name:'missing voucher set',recordsets:[[]]},
  {name:'extra result set',recordsets:[[],[],[]]},
  {name:'non-array wallet set',recordsets:[{},[]]},
  {name:'non-array voucher set',recordsets:[[],null]},
 ])('rejects $name instead of reporting an empty balance',async({recordsets})=>{
  stub.query.mockResolvedValueOnce({recordsets});
  await expect(readOwnedUnifiedRewards(tx,identity)).rejects.toMatchObject({code:'REWARD_SNAPSHOT_INVALID',status:409});
 });
 it('distinguishes an empty wallet from a zero balance',async()=>{
  stub.query.mockResolvedValueOnce({recordsets:[[],[]]});
  await expect(readOwnedUnifiedRewards(tx,identity)).resolves.toMatchObject({coins:null,vouchers:[],financiallyEnabled:false});
  stub.query.mockResolvedValueOnce({recordset:[{ClientID:7}]}).mockResolvedValueOnce({recordsets:[[{PointsBalance:0}],[]]});
  await expect(readOwnedUnifiedRewards(tx,identity)).resolves.toMatchObject({coins:0,vouchers:[],financiallyEnabled:false});
 });
});
