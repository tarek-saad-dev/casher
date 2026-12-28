import 'server-only';
import type {ConnectionPool,Transaction} from 'mssql';
import {getPool,sql} from '@/lib/db';
import {isSqlDeadlockVictim} from '@/lib/sales/sqlDeadlockRetry';
import {readStoredTreeSettings,referralTreeEnabled,type ReferralTreeSettings} from './treeSettings';
import {cairoMonthStartUtc,fitsMonthlyCap,milestoneChanges,samePhone,secondVisitRefusal} from './treeModel';

/**
 * CUT CLUB referral tree payouts (behind CUT_CLUB_REFERRAL_TREE_ENABLED).
 *
 * Runs after a sale commits, in its own transaction, so a tree reward can never stop or undo a sale.
 * Every reward has a unique key per tenant, so running the same invoice again changes nothing
 * (admin "reconcile" re-runs recent invoices to catch anything a restart missed).
 * Rewards on an invoice that is later refunded (deleted) or no longer paid are taken back:
 * unspent coins only, never below zero, one reversal movement each. Milestones are checked again
 * and taken back when the tree shrinks below them.
 * Level-1 (25 coins + 1 gem on the friend's first paid invoice) stays with the approved coins program.
 */

type Db={request():InstanceType<typeof sql.Request>};
/** A reward this run actually paid (not withheld, not already there). Used for the customer's WhatsApp moment. */
export type GrantedTreeAward={kind:'LEVEL2'|'SECOND_VISIT_FRIEND'|'SECOND_VISIT_REFERRER'|'MILESTONE';beneficiary:number;
 coins:number;gems:number;titleAr:string|null;milestoneSize:number|null};
export type TreeSyncResult={granted:number;withheld:number;reversed:number;skipped?:string;awards?:GrantedTreeAward[]};
const none=(skipped?:string):TreeSyncResult=>({granted:0,withheld:0,reversed:0,...(skipped?{skipped}:{})});
const validId=(x:unknown):x is number=>Number.isSafeInteger(x)&&(x as number)>0;
class TreeWalletChanged extends Error{constructor(){super('TREE_WALLET_CHANGED');}}

const minor=(x:unknown):number=>{
 const n=Number(x),v=Math.round(n*100);
 if(x==null||!Number.isFinite(n)||n<0||!Number.isSafeInteger(v)||v>9999999999)throw Error('TREE_BALANCE_INVALID');
 return v;
};

export async function readTenantTreeSettings(db:Db,tenantId:string):Promise<{settings:ReferralTreeSettings|null;revision:number|null;stored:boolean}>{
 const r=await db.request().input('tenant',sql.UniqueIdentifier,tenantId).query(`
  SELECT Revision,SettingsJson FROM dbo.CutClubReferralTreeSettings WHERE TenantId=@tenant;`);
 const row=r.recordset[0];
 if(!row)return {settings:null,revision:null,stored:false};
 return {settings:readStoredTreeSettings(row.SettingsJson),revision:Number(row.Revision),stored:true};
}

type AwardDraft={kind:'LEVEL2'|'SECOND_VISIT_FRIEND'|'SECOND_VISIT_REFERRER'|'MILESTONE';key:string;beneficiary:number;
 sourceClient:number|null;claimId:number|null;invoiceId:number|null;milestoneSize:number|null;coins:number;gems:number;titleAr:string|null};

async function postTreeCoins(tx:Transaction,tenant:string,client:number,coins:number,key:string,note:string):Promise<number>{
 const q=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenant).input('owner',sql.Int,client);
 // Same rule as referral coins (owner, 2026-12-22): a customer with no points wallet gets an empty one in the
 // lowest active tier. A wallet that exists but was switched off is left as it is and refuses the reward.
 const wallet=await q().query(`
  IF EXISTS(SELECT 1 FROM dbo.TblClient WITH(UPDLOCK,HOLDLOCK) WHERE TenantId=@tenant AND ClientID=@owner)
   AND NOT EXISTS(SELECT 1 FROM dbo.TblClientLoyalty WITH(UPDLOCK,HOLDLOCK) WHERE ClientID=@owner)
  BEGIN
   DECLARE @tier INT=(SELECT TOP(1) TierID FROM dbo.TblLoyaltyTier WHERE IsActive=1 ORDER BY MinLifetimePoints,TierID);
   IF @tier IS NOT NULL
    INSERT dbo.TblClientLoyalty(ClientID,TierID,PointsBalance,LifetimeEarnedPoints,IsActive) VALUES(@owner,@tier,0,0,1);
  END;
  SELECT cl.ClientLoyaltyID,cl.PointsBalance,cl.LifetimeEarnedPoints
  FROM dbo.TblClient c WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.TblClientLoyalty cl WITH(UPDLOCK,HOLDLOCK) ON cl.ClientID=c.ClientID AND cl.IsActive=1
  WHERE c.TenantId=@tenant AND c.ClientID=@owner;`);
 const w=wallet.recordset[0],loyaltyId=Number(w?.ClientLoyaltyID);
 if(wallet.recordset.length!==1||!validId(loyaltyId))throw Error('TREE_WALLET_UNAVAILABLE');
 const before=minor(w.PointsBalance),lifetime=minor(w.LifetimeEarnedPoints),after=before+coins*100,earned=lifetime+coins*100;
 if(after>9999999999||earned>9999999999)throw Error('TREE_BALANCE_LIMIT');
 const write=()=>q().input('loyalty',sql.Int,loyaltyId)
  .input('before',sql.Decimal(10,2),before/100).input('after',sql.Decimal(10,2),after/100)
  .input('delta',sql.Decimal(10,2),coins).input('lifetime',sql.Decimal(10,2),lifetime/100)
  .input('earned',sql.Decimal(10,2),earned/100).input('key',sql.NVarChar(100),key).input('note',sql.NVarChar(500),note);
 const changed=await write().query(`
  UPDATE cl SET PointsBalance=@after,LifetimeEarnedPoints=@earned,UpdatedAt=SYSUTCDATETIME()
  FROM dbo.TblClientLoyalty cl JOIN dbo.TblClient c ON c.ClientID=cl.ClientID
  WHERE c.TenantId=@tenant AND c.ClientID=@owner AND cl.ClientLoyaltyID=@loyalty AND cl.IsActive=1
   AND cl.PointsBalance=@before AND cl.LifetimeEarnedPoints=@lifetime;`);
 if(changed.rowsAffected[0]!==1)throw new TreeWalletChanged();
 // No invoice reference on the movement row, so a later invoice refund (delete) is never blocked by it.
 const inserted=await write().query(`
  INSERT dbo.TblLoyaltyPointLedger(ClientID,ClientLoyaltyID,MovementType,PointsDelta,PointsBefore,PointsAfter,SourceInvID,SourceInvType,Notes,IdempotencyKey,CreatedAt)
  OUTPUT INSERTED.LedgerID VALUES(@owner,@loyalty,N'REFERRAL_TREE_BONUS',@delta,@before,@after,NULL,NULL,@note,@key,SYSUTCDATETIME());`);
 const id=Number(inserted.recordset[0]?.LedgerID);
 if(!validId(id))throw Error('TREE_LEDGER_MISMATCH');
 return id;
}

async function grant(tx:Transaction,tenant:string,settings:ReferralTreeSettings,revision:number,a:AwardDraft,out?:TreeSyncResult):Promise<'granted'|'withheld'|'exists'>{
 const q=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenant);
 const exists=await q().input('key',sql.NVarChar(64),a.key).query(`
  SELECT AwardID FROM dbo.CutClubReferralTreeAward WITH(UPDLOCK,HOLDLOCK) WHERE TenantId=@tenant AND AwardKey=@key;`);
 if(exists.recordset.length)return 'exists';
 let hold:string|null=null;
 if(a.sourceClient!==null){
  const phones=await q().input('b',sql.Int,a.beneficiary).input('s',sql.Int,a.sourceClient).query(`
   SELECT ClientID,Mobile,Phone FROM dbo.TblClient WHERE TenantId=@tenant AND ClientID IN(@b,@s);`);
  const b=phones.recordset.find((r:{ClientID:number})=>Number(r.ClientID)===a.beneficiary);
  const s=phones.recordset.find((r:{ClientID:number})=>Number(r.ClientID)===a.sourceClient);
  if(!b)return 'exists'; // beneficiary not in this tenant: nothing to pay
  // Two "different" customers on one phone number: the classic fake second account. Held for staff review.
  if(s&&(samePhone(b.Mobile,s.Mobile)||samePhone(b.Phone,s.Phone)||samePhone(b.Mobile,s.Phone)||samePhone(b.Phone,s.Mobile)))hold='SAME_PHONE';
 }
 if(!hold&&a.coins>0&&a.kind!=='MILESTONE'){
  const month=await q().input('b',sql.Int,a.beneficiary).input('since',sql.DateTime2,cairoMonthStartUtc(new Date())).query(`
   SELECT ISNULL(SUM(CAST(Coins AS BIGINT)),0) AS Used FROM dbo.CutClubReferralTreeAward WITH(UPDLOCK,HOLDLOCK)
   WHERE TenantId=@tenant AND BeneficiaryClientID=@b AND Status=N'ACTIVE' AND Kind<>N'MILESTONE' AND CreatedAtUtc>=@since;`);
  if(!fitsMonthlyCap(Number(month.recordset[0]?.Used??0),a.coins,settings.limits.monthlyCoinCap))hold='MONTHLY_CAP';
 }
 const ledger=!hold&&a.coins>0?await postTreeCoins(tx,tenant,a.beneficiary,a.coins,'REFERRAL-TREE-'+tenant+'-'+a.key,
  'CUT CLUB referral tree: '+a.kind):null;
 await q().input('key',sql.NVarChar(64),a.key).input('kind',sql.NVarChar(24),a.kind).input('b',sql.Int,a.beneficiary)
  .input('sc',sql.Int,a.sourceClient).input('claim',sql.BigInt,a.claimId).input('inv',sql.Int,a.invoiceId)
  .input('size',sql.Int,a.milestoneSize).input('coins',sql.Int,a.coins).input('gems',sql.Int,a.gems)
  .input('title',sql.NVarChar(40),a.titleAr).input('status',sql.NVarChar(16),hold?'WITHHELD':'ACTIVE')
  .input('hold',sql.NVarChar(24),hold).input('ledger',sql.Int,ledger).input('rev',sql.Int,revision).query(`
  INSERT dbo.CutClubReferralTreeAward(TenantId,AwardKey,Kind,BeneficiaryClientID,SourceClientID,SourceClaimID,SourceInvID,MilestoneSize,
   Coins,Gems,TitleAr,Status,HoldReason,CoinLedgerID,SettingsRevision)
  VALUES(@tenant,@key,@kind,@b,@sc,@claim,@inv,@size,@coins,@gems,@title,@status,@hold,@ledger,@rev);`);
 if(!hold&&out)(out.awards??=[]).push({kind:a.kind,beneficiary:a.beneficiary,coins:a.coins,gems:a.gems,titleAr:a.titleAr,milestoneSize:a.milestoneSize});
 return hold?'withheld':'granted';
}

type AwardRow={AwardID:number|string;TenantId:string;BeneficiaryClientID:number;Coins:number;Status:string;CoinLedgerID:number|null};
async function reverseAward(tx:Transaction,row:AwardRow,reason:string):Promise<boolean>{
 const tenant=String(row.TenantId).toLowerCase(),id=Number(row.AwardID);
 const q=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenant).input('id',sql.BigInt,id);
 let reversal:number|null=null;
 if(row.Status==='ACTIVE'&&Number(row.Coins)>0&&row.CoinLedgerID!=null){
  const owner=Number(row.BeneficiaryClientID);
  const orig=await q().input('ledger',sql.Int,Number(row.CoinLedgerID)).query(`
   SELECT ClientLoyaltyID FROM dbo.TblLoyaltyPointLedger WITH(HOLDLOCK) WHERE LedgerID=@ledger AND MovementType=N'REFERRAL_TREE_BONUS';`);
  const loyaltyId=Number(orig.recordset[0]?.ClientLoyaltyID);
  if(!validId(loyaltyId))throw Error('TREE_LEDGER_MISMATCH');
  const w=await q().input('owner',sql.Int,owner).input('loyalty',sql.Int,loyaltyId).query(`
   SELECT cl.PointsBalance,cl.LifetimeEarnedPoints FROM dbo.TblClient c WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.TblClientLoyalty cl WITH(UPDLOCK,HOLDLOCK) ON cl.ClientID=c.ClientID AND cl.ClientLoyaltyID=@loyalty
   WHERE c.TenantId=@tenant AND c.ClientID=@owner;`);
  if(w.recordset.length!==1)throw Error('TREE_WALLET_UNAVAILABLE');
  const before=minor(w.recordset[0].PointsBalance),lifetime=minor(w.recordset[0].LifetimeEarnedPoints);
  const take=Math.min(Number(row.Coins)*100,before),after=before-take,earned=Math.max(0,lifetime-take);
  const write=()=>q().input('owner',sql.Int,owner).input('loyalty',sql.Int,loyaltyId)
   .input('before',sql.Decimal(10,2),before/100).input('after',sql.Decimal(10,2),after/100).input('delta',sql.Decimal(10,2),-take/100)
   .input('lifetime',sql.Decimal(10,2),lifetime/100).input('earned',sql.Decimal(10,2),earned/100)
   .input('key',sql.NVarChar(100),'REFERRAL-TREE-REV-'+tenant+'-'+id).input('reason',sql.NVarChar(32),reason);
  if(take>0){
   const changed=await write().query(`
    UPDATE cl SET PointsBalance=@after,LifetimeEarnedPoints=@earned,UpdatedAt=SYSUTCDATETIME()
    FROM dbo.TblClientLoyalty cl JOIN dbo.TblClient c ON c.ClientID=cl.ClientID
    WHERE c.TenantId=@tenant AND c.ClientID=@owner AND cl.ClientLoyaltyID=@loyalty
     AND cl.PointsBalance=@before AND cl.LifetimeEarnedPoints=@lifetime;`);
   if(changed.rowsAffected[0]!==1)throw new TreeWalletChanged();
  }
  // Written even when nothing is left to take, so the take-back is recorded once.
  const ins=await write().query(`
   INSERT dbo.TblLoyaltyPointLedger(ClientID,ClientLoyaltyID,MovementType,PointsDelta,PointsBefore,PointsAfter,SourceInvID,SourceInvType,Notes,IdempotencyKey,CreatedAt)
   OUTPUT INSERTED.LedgerID VALUES(@owner,@loyalty,N'REFERRAL_TREE_REVERSAL',@delta,@before,@after,NULL,NULL,CONCAT(N'CUT CLUB referral tree taken back: ',@reason),@key,SYSUTCDATETIME());`);
  reversal=Number(ins.recordset[0]?.LedgerID);
  if(!validId(reversal))throw Error('TREE_LEDGER_MISMATCH');
 }
 const done=await q().input('rl',sql.Int,reversal).input('reason',sql.NVarChar(32),reason).query(`
  UPDATE dbo.CutClubReferralTreeAward SET Status=N'REVERSED',ReversedAtUtc=SYSUTCDATETIME(),ReversalLedgerID=@rl,ReversalReason=@reason
  WHERE TenantId=@tenant AND AwardID=@id AND Status IN(N'ACTIVE',N'WITHHELD');`);
 return done.rowsAffected[0]===1;
}

/** People in `root`'s tree within `depth` levels, counting only friends whose first paid visit stands. */
export async function treeSizeIn(db:Db,tenant:string,root:number,depth:1|2):Promise<number>{
 const r=await db.request().input('tenant',sql.UniqueIdentifier,tenant).input('root',sql.Int,root).input('depth',sql.Int,depth).query(`
  SELECT (SELECT COUNT_BIG(*) FROM dbo.TblReferralVisitClaim c1 WITH(HOLDLOCK)
    WHERE c1.TenantId=@tenant AND c1.ReferrerClientID=@root AND c1.Status=N'APPLIED')
   +CASE WHEN @depth<2 THEN 0 ELSE (SELECT COUNT_BIG(*) FROM dbo.TblReferralVisitClaim c1 WITH(HOLDLOCK)
    JOIN dbo.TblReferralVisitClaim c2 WITH(HOLDLOCK) ON c2.TenantId=c1.TenantId AND c2.ReferrerClientID=c1.ReferredClientID
    WHERE c1.TenantId=@tenant AND c1.ReferrerClientID=@root AND c1.Status=N'APPLIED' AND c2.Status=N'APPLIED'
     AND c2.ReferredClientID<>@root) END AS Size;`);
 const n=Number(r.recordset[0]?.Size);
 if(!Number.isSafeInteger(n)||n<0)throw Error('TREE_SIZE_INVALID');
 return n;
}

async function checkMilestones(tx:Transaction,tenant:string,settings:ReferralTreeSettings,revision:number,root:number,out:TreeSyncResult){
 const size=await treeSizeIn({request:()=>new sql.Request(tx)},tenant,root,settings.milestones.depth);
 const rows=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenant).input('root',sql.Int,root).query(`
  SELECT AwardID,TenantId,BeneficiaryClientID,Coins,Status,CoinLedgerID,MilestoneSize,AwardKey
  FROM dbo.CutClubReferralTreeAward WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantId=@tenant AND BeneficiaryClientID=@root AND Kind=N'MILESTONE';`);
 const live=(rows.recordset as Array<AwardRow&{MilestoneSize:number;AwardKey:string}>).filter(r=>r.Status!=='REVERSED');
 const active=new Set(live.map(r=>Number(r.MilestoneSize)));
 // A milestone taken back after a refund can be earned again when the tree grows back.
 const {grant:due,revoke}=milestoneChanges(size,settings.milestones.enabled?settings.milestones.steps:[],active,active);
 for(const sz of revoke)for(const r of live.filter(x=>Number(x.MilestoneSize)===sz))if(await reverseAward(tx,r,'TREE_SHRANK'))out.reversed++;
 for(const step of due){
  const generation=(rows.recordset as Array<{MilestoneSize:number}>).filter(r=>Number(r.MilestoneSize)===step.size).length+1;
  const res=await grant(tx,tenant,settings,revision,{kind:'MILESTONE',key:`MS-${root}-${step.size}-${generation}`,beneficiary:root,
   sourceClient:null,claimId:null,invoiceId:null,milestoneSize:step.size,coins:step.coins,gems:step.gems,titleAr:step.titleAr},out);
  if(res==='granted')out.granted++;else if(res==='withheld')out.withheld++;
 }
}

async function referrerOf(tx:Transaction,tenant:string,client:number,appliedOnly:boolean):Promise<{claimId:number;referrer:number;firstInv:number|null;status:string}|null>{
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenant).input('c',sql.Int,client).query(`
  SELECT ClaimID,ReferrerClientID,FirstPaidInvID,Status FROM dbo.TblReferralVisitClaim WITH(HOLDLOCK)
  WHERE TenantId=@tenant AND ReferredClientID=@c${appliedOnly?" AND Status=N'APPLIED'":''};`);
 const x=r.recordset[0];
 if(!x)return null;
 return {claimId:Number(x.ClaimID),referrer:Number(x.ReferrerClientID),firstInv:x.FirstPaidInvID==null?null:Number(x.FirstPaidInvID),status:String(x.Status)};
}

/** Milestones of the people above `client` (its referrer and, at depth 2, the referrer's referrer). */
async function recheckAncestors(tx:Transaction,tenant:string,settings:ReferralTreeSettings,revision:number,client:number,out:TreeSyncResult){
 const p=await referrerOf(tx,tenant,client,false);
 if(!p)return;
 await checkMilestones(tx,tenant,settings,revision,p.referrer,out);
 if(settings.milestones.depth<2)return;
 const g=await referrerOf(tx,tenant,p.referrer,false);
 if(g&&g.referrer!==client)await checkMilestones(tx,tenant,settings,revision,g.referrer,out);
}

async function syncOnce(pool:ConnectionPool,invoiceId:number):Promise<TreeSyncResult>{
 const tx=new sql.Transaction(pool);
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const out=none();
  const inv=await new sql.Request(tx).input('inv',sql.Int,invoiceId).query(`
   SELECT TOP(2) h.invID,h.ClientID,h.GrandTotal,CONVERT(CHAR(10),h.invDate,23) AS VisitDay,l.TenantId,
    CASE WHEN h.GrandTotal>0 AND h.Payment>=h.GrandTotal AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
     AND NOT EXISTS(SELECT 1 FROM dbo.Location o WHERE o.LegacyBranchId=h.BranchID AND o.TenantId<>l.TenantId)
     THEN 1 ELSE 0 END AS Paid
   FROM dbo.TblinvServHead h WITH(HOLDLOCK)
   JOIN dbo.Location l ON l.LegacyBranchId=h.BranchID AND l.Status=N'active'
   WHERE h.invID=@inv AND h.invType=N'مبيعات';`);
  const h=inv.recordset.length===1?inv.recordset[0]:null;
  const tenant=h?String(h.TenantId).toLowerCase():null;
  // Awards that rest on this invoice: taken back when the invoice is gone (refund) or no longer paid,
  // or when the friend's referral itself was reversed.
  const sourced=await new sql.Request(tx).input('inv',sql.Int,invoiceId).query(`
   SELECT a.AwardID,a.TenantId,a.BeneficiaryClientID,a.Coins,a.Status,a.CoinLedgerID,a.SourceClientID,
    CASE WHEN a.SourceClaimID IS NULL OR EXISTS(SELECT 1 FROM dbo.TblReferralVisitClaim c WHERE c.TenantId=a.TenantId
     AND c.ClaimID=a.SourceClaimID AND c.Status=N'APPLIED') THEN 1 ELSE 0 END AS ClaimStands
   FROM dbo.CutClubReferralTreeAward a WITH(UPDLOCK,HOLDLOCK)
   WHERE a.SourceInvID=@inv AND a.Status IN(N'ACTIVE',N'WITHHELD');`);
  const stale=(sourced.recordset as Array<AwardRow&{SourceClientID:number|null;ClaimStands:number}>)
   .filter(a=>!h||Number(h.Paid)!==1||String(a.TenantId).toLowerCase()!==tenant||Number(a.ClaimStands)!==1);
  // The friend's own first visit was refunded: the level-2 rewards paid to the friend's referrer for the
  // people the friend brought in rested on that link, so they go too.
  if(!h||Number(h.Paid)!==1){
   const link=await new sql.Request(tx).input('inv',sql.Int,invoiceId).query(`
    SELECT a.AwardID,a.TenantId,a.BeneficiaryClientID,a.Coins,a.Status,a.CoinLedgerID,a.SourceClientID,1 AS ClaimStands
    FROM dbo.TblReferralVisitClaim c
    JOIN dbo.TblReferralVisitClaim kid ON kid.TenantId=c.TenantId AND kid.ReferrerClientID=c.ReferredClientID
    JOIN dbo.CutClubReferralTreeAward a WITH(UPDLOCK,HOLDLOCK) ON a.TenantId=c.TenantId AND a.Kind=N'LEVEL2'
     AND a.BeneficiaryClientID=c.ReferrerClientID AND a.SourceClaimID=kid.ClaimID AND a.Status IN(N'ACTIVE',N'WITHHELD')
    WHERE c.FirstPaidInvID=@inv AND c.FirstPaidInvType=N'مبيعات';`);
   for(const a of link.recordset as typeof stale)if(!stale.some(x=>String(x.AwardID)===String(a.AwardID)))stale.push(a);
  }
  const touched=new Map<string,Set<number>>();
  const touch=(t:string,c:number)=>{const s=touched.get(t)??new Set<number>();s.add(c);touched.set(t,s);};
  // A friend's first paid visit was refunded: the trees above that friend shrank, even when no tree reward
  // rested on the invoice itself.
  if(!h||Number(h.Paid)!==1){
   const lost=await new sql.Request(tx).input('inv',sql.Int,invoiceId).query(`
    SELECT TenantId,ReferredClientID FROM dbo.TblReferralVisitClaim WHERE FirstPaidInvID=@inv AND FirstPaidInvType=N'مبيعات';`);
   for(const c of lost.recordset as Array<{TenantId:string;ReferredClientID:number}>)touch(String(c.TenantId).toLowerCase(),Number(c.ReferredClientID));
  }
  for(const a of stale){
   if(await reverseAward(tx,a,!h?'INVOICE_REFUNDED':Number(h.Paid)!==1?'INVOICE_NOT_PAID':'REFERRAL_REVERSED'))out.reversed++;
   if(a.SourceClientID!=null)touch(String(a.TenantId).toLowerCase(),Number(a.SourceClientID));
  }
  // After a take-back, the trees above the friend may have shrunk: check those milestones again.
  for(const [t,clients] of touched){
   const s=await readTenantTreeSettings({request:()=>new sql.Request(tx)},t);
   if(s.settings&&s.revision)for(const c of clients)await recheckAncestors(tx,t,s.settings,s.revision,c,out);
  }
  if(!h||!tenant||Number(h.Paid)!==1||!validId(Number(h.ClientID))){await tx.commit();return h?out:{...out,skipped:'INVOICE_NOT_FOUND'};}
  const {settings,revision}=await readTenantTreeSettings({request:()=>new sql.Request(tx)},tenant);
  // Payouts only follow numbers the owner saved in admin CUT CLUB; never the code's suggestions.
  if(!settings||!revision){await tx.commit();return {...out,skipped:'NO_SETTINGS'};}
  const client=Number(h.ClientID);
  const claim=await referrerOf(tx,tenant,client,true);
  if(!claim||!claim.firstInv){await tx.commit();return {...out,skipped:'NOT_REFERRED'};}
  const tally=(r:'granted'|'withheld'|'exists')=>{if(r==='granted')out.granted++;else if(r==='withheld')out.withheld++;};
  if(claim.firstInv===invoiceId){
   // The friend's first paid visit: the level-1 reward is the coins program's. The tree adds level 2.
   const g=await referrerOf(tx,tenant,claim.referrer,true);
   if(g&&g.referrer!==client&&settings.level2.enabled&&settings.level2.coins>0)
    tally(await grant(tx,tenant,settings,revision,{kind:'LEVEL2',key:`L2-${claim.claimId}`,beneficiary:g.referrer,sourceClient:client,
     claimId:claim.claimId,invoiceId,milestoneSize:null,coins:settings.level2.coins,gems:0,titleAr:null},out));
   await recheckAncestors(tx,tenant,settings,revision,client,out);
  }else{
   const first=await new sql.Request(tx).input('inv',sql.Int,claim.firstInv).query(`
    SELECT CONVERT(CHAR(10),invDate,23) AS FirstDay FROM dbo.TblinvServHead WITH(HOLDLOCK) WHERE invID=@inv AND invType=N'مبيعات';`);
   const firstDay=first.recordset[0]?.FirstDay;
   const refusal=firstDay?secondVisitRefusal(settings.secondVisit,{firstInvoiceId:claim.firstInv,invoiceId,firstDay:String(firstDay),
    visitDay:String(h.VisitDay),paidEgp:Number(h.GrandTotal)}):'NO_FIRST_VISIT';
   if(refusal){await tx.commit();return {...out,skipped:refusal};}
   // Once per friend: the first qualifying return visit. Later visits earn the ordinary visit coins only.
   const common={sourceClient:client,claimId:claim.claimId,invoiceId,milestoneSize:null,gems:0,titleAr:null};
   if(settings.secondVisit.friendCoins>0)
    tally(await grant(tx,tenant,settings,revision,{...common,kind:'SECOND_VISIT_FRIEND',key:`SVF-${claim.claimId}`,beneficiary:client,
     sourceClient:claim.referrer,coins:settings.secondVisit.friendCoins},out));
   if(settings.secondVisit.referrerCoins>0)
    tally(await grant(tx,tenant,settings,revision,{...common,kind:'SECOND_VISIT_REFERRER',key:`SVR-${claim.claimId}`,beneficiary:claim.referrer,
     coins:settings.secondVisit.referrerCoins},out));
  }
  await tx.commit();
  return out;
 }catch(e){
  try{await tx.rollback();}catch{/* already rolled back by the server */}
  throw e;
 }
}

/** Idempotent. Safe to call for any invoice id, any number of times. */
export async function syncReferralTreeForInvoice(input:{invoiceId:number;pool?:ConnectionPool}):Promise<TreeSyncResult>{
 if(!validId(input.invoiceId))throw Error('TREE_INVOICE_INVALID');
 const pool=input.pool??await getPool();
 for(let attempt=0;;attempt++){
  try{return await syncOnce(pool,input.invoiceId);}
  catch(e){
   if(attempt>=3||!(isSqlDeadlockVictim(e)||e instanceof TreeWalletChanged))throw e;
   await new Promise(r=>setTimeout(r,60*(attempt+1)+Math.floor(Math.random()*60)));
  }
 }
}

/** Post-commit hook for both sale writers and the invoice delete. Never throws, never blocks the caller.
 * The promise (null when off or failed) lets the sale's WhatsApp moment wait for the tree's rewards. */
export function queueReferralTreeSync(invoiceId:number,why:'sale'|'refund'):Promise<TreeSyncResult|null>|null{
 if(!referralTreeEnabled()||!validId(invoiceId))return null;
 return syncReferralTreeForInvoice({invoiceId}).then(r=>{
  if(r.granted||r.withheld||r.reversed)console.log(`[referral-tree] ${why} invoice=${invoiceId} granted=${r.granted} withheld=${r.withheld} reversed=${r.reversed}`);
  return r;
 }).catch(e=>{console.error(`[referral-tree] ${why} invoice=${invoiceId} failed (non-critical; reconcile retries):`,e instanceof Error?e.message:'unknown');return null;});
}

export async function recheckMilestonesFor(pool:ConnectionPool,tenantId:string,clientId:number):Promise<TreeSyncResult>{
 const tx=new sql.Transaction(pool);
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const out=none();
  const {settings,revision}=await readTenantTreeSettings({request:()=>new sql.Request(tx)},tenantId);
  if(settings&&revision)await checkMilestones(tx,tenantId.toLowerCase(),settings,revision,clientId,out);
  await tx.commit();
  return out;
 }catch(e){try{await tx.rollback();}catch{/* rolled back */}throw e;}
}

/** Admin "reconcile": re-runs recent invoices of referred customers and every reward whose invoice is
 * gone or unpaid. Bounded; each invoice in its own transaction. */
export async function reconcileReferralTree(input:{tenantId:string;days?:number;limit?:number;pool?:ConnectionPool}){
 const pool=input.pool??await getPool();
 const days=Math.min(Math.max(Math.trunc(input.days??120),1),365),limit=Math.min(Math.max(Math.trunc(input.limit??400),1),2000);
 const r=await pool.request().input('tenant',sql.UniqueIdentifier,input.tenantId).input('days',sql.Int,days).input('take',sql.Int,limit).query(`
  SELECT TOP(@take) x.invID FROM (
   SELECT h.invID FROM dbo.TblReferralVisitClaim c
   JOIN dbo.TblinvServHead h ON h.ClientID=c.ReferredClientID AND h.invType=N'مبيعات' AND h.invID>=c.FirstPaidInvID
   JOIN dbo.Location l ON l.LegacyBranchId=h.BranchID AND l.TenantId=c.TenantId
   WHERE c.TenantId=@tenant AND c.Status=N'APPLIED' AND c.AppliedAtUtc>=DATEADD(DAY,-@days,SYSUTCDATETIME())
   UNION
   SELECT a.SourceInvID FROM dbo.CutClubReferralTreeAward a
   WHERE a.TenantId=@tenant AND a.SourceInvID IS NOT NULL AND a.Status IN(N'ACTIVE',N'WITHHELD')
    AND (NOT EXISTS(SELECT 1 FROM dbo.TblinvServHead h WHERE h.invID=a.SourceInvID AND h.invType=N'مبيعات')
     OR NOT EXISTS(SELECT 1 FROM dbo.TblReferralVisitClaim c WHERE c.TenantId=a.TenantId AND c.ClaimID=a.SourceClaimID AND c.Status=N'APPLIED'))
  ) x ORDER BY x.invID;`);
 const total=none();let checked=0,failed=0;
 const add=(s:TreeSyncResult)=>{total.granted+=s.granted;total.withheld+=s.withheld;total.reversed+=s.reversed;};
 for(const row of r.recordset as Array<{invID:number}>){
  checked++;
  try{add(await syncReferralTreeForInvoice({invoiceId:Number(row.invID),pool}));}
  catch{failed++;}
 }
 // Milestones held today: taken back if the tree is now smaller (a refund the post-commit hook missed).
 const holders=await pool.request().input('tenant',sql.UniqueIdentifier,input.tenantId).input('take',sql.Int,limit).query(`
  SELECT DISTINCT TOP(@take) BeneficiaryClientID FROM dbo.CutClubReferralTreeAward
  WHERE TenantId=@tenant AND Kind=N'MILESTONE' AND Status IN(N'ACTIVE',N'WITHHELD');`);
 for(const row of holders.recordset as Array<{BeneficiaryClientID:number}>){
  try{add(await recheckMilestonesFor(pool,input.tenantId,Number(row.BeneficiaryClientID)));}catch{failed++;}
 }
 return {...total,checked,failed,days,limit};
}

export class TreeRevisionConflict extends Error{constructor(){super('TREE_SETTINGS_CHANGED');}}
/** Owner saves the numbers in admin CUT CLUB. Optimistic: the save names the revision it was edited from. */
export async function saveTenantTreeSettings(input:{tenantId:string;expectedRevision:number|null;settings:ReferralTreeSettings;userId:number;pool?:ConnectionPool}){
 const pool=input.pool??await getPool();
 const json=JSON.stringify(input.settings);
 const tx=new sql.Transaction(pool);
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const cur=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,input.tenantId).query(`
   SELECT Revision FROM dbo.CutClubReferralTreeSettings WITH(UPDLOCK,HOLDLOCK) WHERE TenantId=@tenant;`);
  const now=cur.recordset[0]?Number(cur.recordset[0].Revision):null;
  if(now!==input.expectedRevision)throw new TreeRevisionConflict();
  const next=(now??0)+1;
  const w=new sql.Request(tx).input('tenant',sql.UniqueIdentifier,input.tenantId).input('rev',sql.Int,next)
   .input('json',sql.NVarChar(4000),json).input('user',sql.Int,input.userId);
  await w.query(now===null?`
   INSERT dbo.CutClubReferralTreeSettings(TenantId,Revision,SettingsJson,UpdatedByUserID) VALUES(@tenant,@rev,@json,@user);`:`
   UPDATE dbo.CutClubReferralTreeSettings SET Revision=@rev,SettingsJson=@json,UpdatedByUserID=@user,UpdatedAtUtc=SYSUTCDATETIME()
   WHERE TenantId=@tenant;`);
  await tx.commit();
  return {revision:next};
 }catch(e){try{await tx.rollback();}catch{/* rolled back */}throw e;}
}
