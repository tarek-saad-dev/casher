import {beforeAll,afterAll,describe,expect,it,vi} from 'vitest';
import mssql from 'mssql';
const pools=vi.hoisted(()=>({pool:null as unknown}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default,getPool:async()=>pools.pool}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:vi.fn()}));
import {saveTenantTreeSettings,syncReferralTreeForInvoice,reconcileReferralTree,TreeRevisionConflict} from '../referrals/tree/treeEngine';
import {readStaffReferralTree} from '../referrals/tree/treeRead';
import {readClientGems} from '../cut-club/gems';
import {DEFAULT_REFERRAL_TREE_SETTINGS,type ReferralTreeSettings} from '../referrals/tree/treeSettings';

const enabled=process.env.CI==='true'&&process.env.CUT_CLUB_TREE_EPHEMERAL_SQL==='1'&&
 process.env.CUT_CLUB_TREE_EPHEMERAL_HOST==='127.0.0.1'&&!process.env.DB_SERVER&&!process.env.CLOUD_DB_SERVER;
const DB='cutclub_tree_disposable';
const T='413d433e-f36b-1410-8820-009ec495c7e1';
let pool:mssql.ConnectionPool;
const settings=(over:Partial<ReferralTreeSettings['limits']>={}):ReferralTreeSettings=>({
 ...DEFAULT_REFERRAL_TREE_SETTINGS,
 milestones:{enabled:true,depth:2,steps:[{size:3,coins:20,gems:1,titleAr:'صانع شبكة'},{size:5,coins:0,gems:2,titleAr:'سفير CUT'}]},
 limits:{...DEFAULT_REFERRAL_TREE_SETTINGS.limits,...over},
});
const sync=(invoiceId:number)=>syncReferralTreeForInvoice({invoiceId,pool});
async function balance(client:number){
 const r=await pool.request().input('c',mssql.Int,client).query('SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=@c AND IsActive=1');
 return r.recordset.length?Number(r.recordset[0].PointsBalance):null;
}
async function awards(){
 const r=await pool.request().query('SELECT AwardKey,Kind,BeneficiaryClientID AS B,Coins,Gems,Status,HoldReason,ReversalReason FROM dbo.CutClubReferralTreeAward ORDER BY AwardID');
 return r.recordset as Array<{AwardKey:string;Kind:string;B:number;Coins:number;Gems:number;Status:string;HoldReason:string|null;ReversalReason:string|null}>;
}
const award=async(key:string)=>(await awards()).find(a=>a.AwardKey===key);
async function invoice(id:number,client:number,day:string,total=200){
 await pool.request().input('id',mssql.Int,id).input('c',mssql.Int,client).input('d',mssql.Date,day).input('t',mssql.Decimal(10,2),total).query(`
  INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,GrandTotal,Payment,PayDue,isActive,invDate) VALUES(@id,N'مبيعات',@c,1,@t,@t,0,N'no',@d);`);
}
async function claim(referrer:number,referred:number,firstInv:number){
 await pool.request().input('t',mssql.UniqueIdentifier,T).input('r',mssql.Int,referrer).input('f',mssql.Int,referred).input('i',mssql.Int,firstInv).query(`
  INSERT dbo.TblReferralVisitClaim(TenantId,ReferrerClientID,ReferredClientID,Status,FirstPaidInvID,FirstPaidInvType,AppliedAtUtc)
  VALUES(@t,@r,@f,N'APPLIED',@i,N'مبيعات',SYSUTCDATETIME());`);
}

describe.skipIf(!enabled)('CUT CLUB referral tree in disposable SQL Server 2022',()=>{
 beforeAll(async()=>{
  pool=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,database:DB,user:'sa',
   password:process.env.CUT_CLUB_TREE_EPHEMERAL_SA_PASSWORD!,options:{encrypt:false,trustServerCertificate:true},pool:{max:12,min:0}}).connect();
  pools.pool=pool;
  await pool.request().input('t',mssql.UniqueIdentifier,T).query(`
   INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES(@t,1,N'active');
   INSERT dbo.TblLoyaltyTier(TierID,TierCode,TierNameAr,TierNameEn,SortOrder,MinLifetimePoints,IsActive) VALUES
    (1,N'BRONZE',N'برونز',N'Bronze',1,0,1),(2,N'SILVER',N'فضي',N'Silver',2,500,1);
   INSERT dbo.TblClient(ClientID,TenantId,Name,Mobile) VALUES
    (1,@t,N'عمرو سالم',N'01000000001'),(2,@t,N'باسل',N'01000000002'),(3,@t,N'كمال',N'01000000003'),
    (4,@t,N'دينا',N'+20 100 000 0001'),(5,@t,N'إيهاب',N'01000000005'),(6,@t,N'فادي',N'01000000006'),(7,@t,N'سامي',N'01000000007');
   INSERT dbo.TblClientLoyalty(ClientID,TierID,PointsBalance,LifetimeEarnedPoints,IsActive) VALUES(1,1,0,0,1),(2,1,0,0,1);`);
  await invoice(101,2,'2026-11-01',90);await claim(1,2,101);
  await invoice(102,3,'2026-11-05',90);await claim(2,3,102);
  await invoice(103,4,'2026-11-05',90);await claim(1,4,103);
  await invoice(104,5,'2026-11-06',90);await claim(3,5,104);
  await invoice(108,6,'2026-11-07',90);await claim(1,6,108);
  await invoice(105,2,'2026-11-02');await invoice(106,2,'2026-11-10');await invoice(109,2,'2026-11-15',50);
  await invoice(107,4,'2026-11-20');
 });
 afterAll(async()=>{await pool?.close();});

 it('pays nothing until the owner has saved the numbers',async()=>{
  expect(await sync(102)).toMatchObject({granted:0,skipped:'NO_SETTINGS'});
  expect(await awards()).toEqual([]);
 });
 it('saves settings with a revision and refuses a stale save',async()=>{
  expect(await saveTenantTreeSettings({tenantId:T,expectedRevision:null,settings:settings(),userId:13,pool})).toEqual({revision:1});
  await expect(saveTenantTreeSettings({tenantId:T,expectedRevision:null,settings:settings(),userId:13,pool})).rejects.toBeInstanceOf(TreeRevisionConflict);
 });
 it('on a friend\'s first paid visit: milestone for the tree it completes, no level-2 at the top',async()=>{
  // Customer 1's tree within two levels: 2, 4, 6 and 3 (under 2) = 4 people. 5 is three levels down.
  expect(await sync(101)).toMatchObject({granted:1});
  expect(await award('MS-1-3-1')).toMatchObject({Kind:'MILESTONE',B:1,Coins:20,Gems:1,Status:'ACTIVE'});
  expect(await balance(1)).toBe(20);
 });
 it('pays level 2 once to the referrer\'s referrer, and running again changes nothing',async()=>{
  expect(await sync(102)).toMatchObject({granted:1});
  expect(await award('L2-2')).toMatchObject({Kind:'LEVEL2',B:1,Coins:5,Status:'ACTIVE'});
  expect(await sync(102)).toMatchObject({granted:0,withheld:0,reversed:0});
  await sync(104);
  expect(await award('L2-4')).toMatchObject({B:2,Coins:5});
  expect(await balance(1)).toBe(25);
 });
 it('pays the second visit to both, once, only on a later day',async()=>{
  expect(await sync(105)).toMatchObject({granted:0,skipped:'TOO_SOON'});
  const back=await sync(106);
  expect(back).toMatchObject({granted:2});
  // The WhatsApp moment reads what this run paid: the friend's and the referrer's return coins.
  expect(back.awards?.map(a=>[a.kind,a.beneficiary,a.coins]).sort()).toEqual([['SECOND_VISIT_FRIEND',2,15],['SECOND_VISIT_REFERRER',1,15]]);
  expect(await award('SVF-1')).toMatchObject({B:2,Coins:15,Status:'ACTIVE'});
  expect(await award('SVR-1')).toMatchObject({B:1,Coins:15,Status:'ACTIVE'});
  expect(await sync(109)).toMatchObject({granted:0});
  expect(await balance(1)).toBe(40);
  expect(await balance(2)).toBe(20);
 });
 it('holds rewards between two accounts on one phone number for staff review',async()=>{
  const before=await balance(1);
  expect(await sync(107)).toMatchObject({granted:0,withheld:2});
  expect(await award('SVF-3')).toMatchObject({B:4,Status:'WITHHELD',HoldReason:'SAME_PHONE'});
  expect(await award('SVR-3')).toMatchObject({B:1,Status:'WITHHELD',HoldReason:'SAME_PHONE'});
  expect(await balance(1)).toBe(before);
 });
 it('counts milestone gems in the customer\'s gems, and shows the tree to staff',async()=>{
  const g=await readClientGems({tenantId:T,clientId:1,db:pool,pricingV2:false,tree:true});
  expect(g?.gems).toBe(4); // three friends who paid + one milestone gem
  const off=await readClientGems({tenantId:T,clientId:1,db:pool,pricingV2:false,tree:false});
  expect(off?.gems).toBe(3);
  const t=await readStaffReferralTree({tenantId:T,clientId:1,db:pool});
  expect(t?.size).toBe(4);
  expect(t?.nodes.map(n=>[n.clientId,n.depth])).toEqual([[2,1],[4,1],[6,1],[3,2]]);
  expect(t?.flags.samePhone).toBe(1);
  expect(t?.milestones.title).toBe('صانع شبكة');
 });
 it('takes rewards back when the friend\'s first invoice is refunded, never below zero',async()=>{
  await pool.request().query(`DELETE dbo.TblinvServHead WHERE invID=102;
   UPDATE dbo.TblReferralVisitClaim SET Status=N'REVERSED' WHERE FirstPaidInvID=102;`);
  const r=await sync(102);
  expect(r.reversed).toBe(2); // level 2 to 1 for 3, and level 2 to 2 for 5 (who came through 3)
  expect(await award('L2-2')).toMatchObject({Status:'REVERSED',ReversalReason:'INVOICE_REFUNDED'});
  expect(await award('L2-4')).toMatchObject({Status:'REVERSED'});
  expect(await award('MS-1-3-1')).toMatchObject({Status:'ACTIVE'}); // 2, 4 and 6 still make 3
  expect(await balance(1)).toBe(35);
  expect(await balance(2)).toBe(15);
  const moves=await pool.request().query(`SELECT COUNT(*) AS N FROM dbo.TblLoyaltyPointLedger WHERE MovementType=N'REFERRAL_TREE_REVERSAL'`);
  expect(moves.recordset[0].N).toBe(2);
  expect((await sync(102)).reversed).toBe(0);
 });
 it('takes a milestone back when the tree drops below it, and gives it again when it grows back',async()=>{
  await pool.request().query(`DELETE dbo.TblinvServHead WHERE invID=108;UPDATE dbo.TblReferralVisitClaim SET Status=N'REVERSED' WHERE FirstPaidInvID=108;`);
  expect((await sync(108)).reversed).toBe(1);
  expect(await award('MS-1-3-1')).toMatchObject({Status:'REVERSED',ReversalReason:'TREE_SHRANK'});
  await invoice(110,7,'2026-11-21',90);await claim(1,7,110);
  await sync(110);
  expect(await award('MS-1-3-2')).toMatchObject({Status:'ACTIVE',Gems:1});
 });
 it('withholds coins over the monthly cap, and parallel runs never pay twice',async()=>{
  await saveTenantTreeSettings({tenantId:T,expectedRevision:1,settings:settings({monthlyCoinCap:20}),userId:13,pool});
  await invoice(111,7,'2026-12-01');
  const runs=await Promise.all([sync(111),sync(111),sync(111)]);
  expect(runs.reduce((n,r)=>n+r.granted+r.withheld,0)).toBe(2);
  expect(await award('SVF-6')).toMatchObject({B:7,Status:'ACTIVE',Coins:15});
  expect(await award('SVR-6')).toMatchObject({B:1,Status:'WITHHELD',HoldReason:'MONTHLY_CAP'});
  const keys=await pool.request().query(`SELECT COUNT(*) AS N,COUNT(DISTINCT AwardKey) AS D FROM dbo.CutClubReferralTreeAward`);
  expect(keys.recordset[0].N).toBe(keys.recordset[0].D);
 });
 it('reconcile re-runs recent invoices without paying anything twice',async()=>{
  const before=await awards();
  const r=await reconcileReferralTree({tenantId:T,pool});
  expect(r.failed).toBe(0);
  expect(r.granted).toBe(0);
  expect((await awards()).length).toBe(before.length);
 });
});
