import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {DraftError} from './programDraftContract';
import {assertDisposableReferralTransaction} from './programAllocationFixtureGuard';
import {stagingAwardUnitAllowed} from './programStagingVoucherPilotPolicy';
import {assertRollbackReferralWriterTransaction,disposableDynamicCoinsEnabled,isStagingVoucherPilotTransaction} from './programWriterRollbackGuard';
import {parseProgramId} from './programLifecycle';
const reject=(code:string):never=>{throw new DraftError(code,409);};
const validId=(x:number)=>Number.isSafeInteger(x)&&x>0;
const minor=(x:unknown):number=>{
 if(x==null)reject('COIN_BALANCE_INVALID');
 const n=Number(x),v=Math.round(n*100);
 if(!Number.isFinite(n)||n<0||!Number.isSafeInteger(v)||v/100!==n||v>9999999999)reject('COIN_BALANCE_INVALID');
 return v;
};
type CoinPosting={tenantId:string;claimId:number;replay:boolean;branchId?:number};
/** Isolated CI and explicitly enrolled staging transactions only.
 * Production loyalty procedures, tier policy and concurrent spend writers
 * require verification before activation. The caller owns the transaction. */
export async function postDisposableReferralCoins(tx:Transaction,input:CoinPosting){
 await assertDisposableReferralTransaction(tx);
 return postReferralCoins(tx,input);
}
export async function postRollbackReferralCoins(tx:Transaction,input:CoinPosting){
 const admitted=isStagingVoucherPilotTransaction(tx)?stagingAwardUnitAllowed('COINS',input):disposableDynamicCoinsEnabled();
 await assertRollbackReferralWriterTransaction(tx,admitted,false,false,input);
 return postReferralCoins(tx,input);
}
async function postReferralCoins(tx:Transaction,input:CoinPosting){
 const tenant=parseProgramId(input.tenantId);
 if(!validId(input.claimId))reject('COIN_CLAIM_INVALID');
 const q=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenant).input('claim',sql.BigInt,input.claimId);
 const allocation=await q().query(`
  SELECT a.ReferrerClientID,a.AwardUnits,a.InvoiceID,c.Status
  FROM dbo.ReferralProgramAllocation a WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.TblReferralVisitClaim c ON c.TenantId=a.TenantId AND c.ClaimID=a.ClaimID AND c.ReferrerClientID=a.ReferrerClientID
  WHERE a.TenantId=@tenant AND a.ClaimID=@claim AND a.RewardUnit=N'COINS';`);
 const r=allocation.recordset[0],award=Number(r?.AwardUnits),owner=Number(r?.ReferrerClientID),invoice=Number(r?.InvoiceID);
 if(allocation.recordset.length!==1||!Number.isSafeInteger(award)||award<0||award>1000000000||!validId(owner)||!validId(invoice)||
    (!input.replay&&r.Status!=='APPLIED')||(input.replay&&!['APPLIED','REVERSED'].includes(r.Status)))reject('COIN_ALLOCATION_INVALID');
 const key='REFERRAL-ALLOC-'+tenant+'-'+input.claimId;
 const lookup=await q().input('key',sql.NVarChar(100),key).query(`
  SELECT l.LedgerID,l.ClientID,l.ClientLoyaltyID,l.MovementType,l.PointsDelta,l.SourceInvID,l.SourceInvType,
   CASE WHEN EXISTS(SELECT 1 FROM dbo.TblClientLoyalty w WITH(HOLDLOCK)
    JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=w.ClientID
    WHERE w.ClientLoyaltyID=l.ClientLoyaltyID AND w.ClientID=l.ClientID AND c.TenantId=@tenant) THEN 1 ELSE 0 END AS OwnedWallet
  FROM dbo.TblLoyaltyPointLedger l WITH(UPDLOCK,HOLDLOCK) WHERE l.IdempotencyKey=@key;`);
 const old=lookup.recordset[0];
 if(award===0){if(old)reject('COIN_LEDGER_MISMATCH');return null;}
 if(old){
  if(!input.replay||lookup.recordset.length!==1||Number(old.ClientID)!==owner||old.MovementType!=='REFERRAL_BONUS'||
   Number(old.PointsDelta)!==award||Number(old.SourceInvID)!==invoice||old.SourceInvType!=='مبيعات'||Number(old.OwnedWallet)!==1||!validId(Number(old.LedgerID)))reject('COIN_LEDGER_MISMATCH');
  return Number(old.LedgerID);
 }
 if(input.replay)reject('COIN_LEDGER_MISSING');
 // Approved (owner, 2026-12-22): a referrer with no points wallet at all gets an empty wallet in
 // the lowest active tier, so the friend's sale never fails for it. A wallet that exists but was
 // switched off is left as it is and still refuses the award.
 const wallet=await q().input('owner',sql.Int,owner).query(`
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
 if(wallet.recordset.length!==1||!validId(loyaltyId))reject('COIN_WALLET_UNAVAILABLE');
 const before=minor(w.PointsBalance),lifetime=minor(w.LifetimeEarnedPoints),after=before+award*100,earned=lifetime+award*100;
 if(after>9999999999||earned>9999999999)reject('COIN_BALANCE_LIMIT');
 const write=()=>q().input('owner',sql.Int,owner).input('loyalty',sql.Int,loyaltyId)
  .input('before',sql.Decimal(10,2),before/100).input('after',sql.Decimal(10,2),after/100)
  .input('delta',sql.Decimal(10,2),award).input('lifetime',sql.Decimal(10,2),lifetime/100)
  .input('earned',sql.Decimal(10,2),earned/100).input('invoice',sql.Int,invoice).input('key',sql.NVarChar(100),key);
 const changed=await write().query(`
  UPDATE cl SET PointsBalance=@after,LifetimeEarnedPoints=@earned,UpdatedAt=SYSUTCDATETIME()
  FROM dbo.TblClientLoyalty cl JOIN dbo.TblClient c ON c.ClientID=cl.ClientID
  WHERE c.TenantId=@tenant AND c.ClientID=@owner AND cl.ClientLoyaltyID=@loyalty AND cl.IsActive=1
   AND cl.PointsBalance=@before AND cl.LifetimeEarnedPoints=@lifetime;`);
 if(changed.rowsAffected[0]!==1)reject('COIN_WALLET_CHANGED');
 const inserted=await write().query(`
  INSERT dbo.TblLoyaltyPointLedger(ClientID,ClientLoyaltyID,MovementType,PointsDelta,PointsBefore,PointsAfter,SourceInvID,SourceInvType,Notes,IdempotencyKey,CreatedAt)
  OUTPUT INSERTED.LedgerID VALUES(@owner,@loyalty,N'REFERRAL_BONUS',@delta,@before,@after,@invoice,N'مبيعات',N'Program referral reward',@key,SYSUTCDATETIME());`);
 const ledgerId=Number(inserted.recordset[0]?.LedgerID);
 if(!validId(ledgerId))reject('COIN_LEDGER_MISMATCH');
 return ledgerId;
}

/** Approved policy (owner, 2026-12-21): when the source invoice of a coin award is
 * fully refunded, take back the coins the referrer has not spent yet. Never below
 * zero; one REFERRAL_BONUS_REVERSAL ledger row; idempotent per claim.
 * The caller owns the transaction and has already admitted it as a writer. */
export async function reverseReferralCoinsOnSourceRefund(tx:Transaction,input:{tenantId:string;claimId:number;invoiceId:number;branchId?:number}){
 const admitted=isStagingVoucherPilotTransaction(tx)?stagingAwardUnitAllowed('COINS',input):disposableDynamicCoinsEnabled();
 await assertRollbackReferralWriterTransaction(tx,admitted,false,false,input);
 const tenant=parseProgramId(input.tenantId);
 if(!validId(input.claimId)||!validId(input.invoiceId))reject('COIN_CLAIM_INVALID');
 const q=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenant).input('claim',sql.BigInt,input.claimId);
 const allocation=await q().query(`
  SELECT a.ReferrerClientID,a.AwardUnits,a.InvoiceID
  FROM dbo.ReferralProgramAllocation a WITH(UPDLOCK,HOLDLOCK)
  WHERE a.TenantId=@tenant AND a.ClaimID=@claim AND a.RewardUnit=N'COINS';`);
 const a=allocation.recordset[0],award=Number(a?.AwardUnits),owner=Number(a?.ReferrerClientID);
 if(allocation.recordset.length!==1||!Number.isSafeInteger(award)||award<0||award>1000000000||!validId(owner)||Number(a?.InvoiceID)!==input.invoiceId)
  reject('COIN_ALLOCATION_INVALID');
 if(award===0)return {takenMinor:0,ledgerId:null as number|null};
 const awardKey='REFERRAL-ALLOC-'+tenant+'-'+input.claimId,reverseKey='REFERRAL-REV-ALLOC-'+tenant+'-'+input.claimId;
 const rows=await q().input('award',sql.NVarChar(100),awardKey).input('reverse',sql.NVarChar(100),reverseKey).query(`
  SELECT l.LedgerID,l.IdempotencyKey,l.ClientID,l.ClientLoyaltyID,l.PointsDelta,l.MovementType
  FROM dbo.TblLoyaltyPointLedger l WITH(UPDLOCK,HOLDLOCK)
  WHERE l.IdempotencyKey IN (@award,@reverse);`);
 const awarded=rows.recordset.find((r:{IdempotencyKey:string})=>r.IdempotencyKey===awardKey);
 if(rows.recordset.some((r:{IdempotencyKey:string})=>r.IdempotencyKey===reverseKey))reject('COIN_REVERSAL_EXISTS');
 // No award row means the coins were never posted; nothing to take back.
 if(!awarded)return {takenMinor:0,ledgerId:null as number|null};
 if(Number(awarded.ClientID)!==owner||awarded.MovementType!=='REFERRAL_BONUS'||Number(awarded.PointsDelta)!==award)reject('COIN_LEDGER_MISMATCH');
 const loyaltyId=Number(awarded.ClientLoyaltyID);
 const wallet=await q().input('owner',sql.Int,owner).input('loyalty',sql.Int,loyaltyId).query(`
  SELECT cl.PointsBalance,cl.LifetimeEarnedPoints
  FROM dbo.TblClient c WITH(UPDLOCK,HOLDLOCK)
  JOIN dbo.TblClientLoyalty cl WITH(UPDLOCK,HOLDLOCK) ON cl.ClientID=c.ClientID AND cl.ClientLoyaltyID=@loyalty
  WHERE c.TenantId=@tenant AND c.ClientID=@owner;`);
 const w=wallet.recordset[0];
 if(wallet.recordset.length!==1)reject('COIN_WALLET_UNAVAILABLE');
 const before=minor(w.PointsBalance),lifetime=minor(w.LifetimeEarnedPoints);
 const take=Math.min(award*100,before),after=before-take,earned=Math.max(0,lifetime-take);
 const write=()=>q().input('owner',sql.Int,owner).input('loyalty',sql.Int,loyaltyId)
  .input('before',sql.Decimal(10,2),before/100).input('after',sql.Decimal(10,2),after/100)
  .input('delta',sql.Decimal(10,2),-take/100).input('lifetime',sql.Decimal(10,2),lifetime/100)
  .input('earned',sql.Decimal(10,2),earned/100).input('invoice',sql.Int,input.invoiceId).input('key',sql.NVarChar(100),reverseKey);
 if(take>0){
  const changed=await write().query(`
   UPDATE cl SET PointsBalance=@after,LifetimeEarnedPoints=@earned,UpdatedAt=SYSUTCDATETIME()
   FROM dbo.TblClientLoyalty cl JOIN dbo.TblClient c ON c.ClientID=cl.ClientID
   WHERE c.TenantId=@tenant AND c.ClientID=@owner AND cl.ClientLoyaltyID=@loyalty
    AND cl.PointsBalance=@before AND cl.LifetimeEarnedPoints=@lifetime;`);
  if(changed.rowsAffected[0]!==1)reject('COIN_WALLET_CHANGED');
 }
 // The reversal row is written even when nothing is left to take, so the refund is recorded once.
 const inserted=await write().query(`
  INSERT dbo.TblLoyaltyPointLedger(ClientID,ClientLoyaltyID,MovementType,PointsDelta,PointsBefore,PointsAfter,SourceInvID,SourceInvType,Notes,IdempotencyKey,CreatedAt)
  OUTPUT INSERTED.LedgerID VALUES(@owner,@loyalty,N'REFERRAL_BONUS_REVERSAL',@delta,@before,@after,NULL,NULL,
   CONCAT(N'Referral reward taken back, invoice ',@invoice),@key,SYSUTCDATETIME());`);
 const ledgerId=Number(inserted.recordset[0]?.LedgerID);
 if(!validId(ledgerId))reject('COIN_LEDGER_MISMATCH');
 // The friend's invoice is deleted in the same transaction and the ledger keeps a
 // foreign key to it. The referrer's award row is detached from the invoice so it
 // survives as history; ReferralProgramAllocation keeps the invoice number.
 const detached=await q().input('awardLedger',sql.BigInt,Number(awarded.LedgerID)).input('invoice',sql.Int,input.invoiceId).query(`
  UPDATE dbo.TblLoyaltyPointLedger SET SourceInvID=NULL,SourceInvType=NULL
  WHERE LedgerID=@awardLedger AND SourceInvID=@invoice AND MovementType=N'REFERRAL_BONUS';`);
 if(detached.rowsAffected[0]!==1)reject('COIN_LEDGER_MISMATCH');
 return {takenMinor:take,ledgerId};
}
