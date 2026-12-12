import 'server-only';
import {getPool,sql} from '@/lib/db';
import {DraftError} from './programDraftContract';
import {stagingAwardUnitAllowed} from './programStagingVoucherPilotPolicy';
import {disposableDynamicCheckoutEnabled,assertDisposableDynamicCheckoutTransaction,disposableAwardUnitAllowed,enrollStagingVoucherPilotTransaction} from './programWriterRollbackGuard';
import {disposableReferralQuote} from './programSaleFixtureTransaction';
import {lifecycleManagementEnabled} from './programLifecycleRepository';
import {readReferralProgramSelection,type ReferralSelectionInput} from './programSelectionFixtureRepository';
export function dynamicPosPreviewEnabled(){
 return process.env.REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED==='true'&&lifecycleManagementEnabled();
}
/** Staff diagnostic read only. Never call a mutation adapter, even when enabled. */
export async function readDynamicPosPreview(input:ReferralSelectionInput){
 if(!dynamicPosPreviewEnabled())throw new DraftError('DYNAMIC_PREVIEW_DISABLED',503);
 const tx=new sql.Transaction(await getPool());
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const result=await readReferralProgramSelection(tx,input);
  const pilot=result.kind==='MATCH'&&stagingAwardUnitAllowed(result.reward.unit,input);
  const checkout=!pilot&&disposableDynamicCheckoutEnabled()&&result.kind==='MATCH'&&disposableAwardUnitAllowed(result.reward.unit);
  if(pilot)await enrollStagingVoucherPilotTransaction(tx,input,'award');
  else if(checkout)await assertDisposableDynamicCheckoutTransaction(tx);
  await tx.commit();
  // Expose no owner identifiers, reward balances, raw rule JSON or other
  // internal facts. The cashier is NOT authorized to collect this quote.
  const base={previewOnly:true as const,financiallyEnabled:false as const,checkoutAvailable:false as const};
  if(result.kind==='NO_MATCH')return {...base,kind:result.kind};
  if(result.kind==='BLOCKED')return {...base,kind:result.kind,reason:result.reason};
  return {...base,...(pilot?{checkoutAvailable:true,...(result.reward.unit==='COINS'?{stagingCoinAwardPilot:true}:result.reward.unit==='CREDIT_MINOR'?{stagingCreditAwardPilot:true}:{stagingVoucherPilot:true}),quote:disposableReferralQuote(result)}:checkout?{checkoutAvailable:true,disposableCheckout:true,quote:disposableReferralQuote(result)}:{}),kind:result.kind,programId:result.programId,version:result.version,lifecycleRevision:result.lifecycleRevision,
   friendDiscountBps:result.friendDiscountBps,subtotalMinor:Math.round(result.pricing.subTotal*100),
   discountMinor:Math.round(result.pricing.headerDiscountValue*100),payableMinor:Math.round(result.pricing.grandTotal*100)};
 }catch(e){await tx.rollback().catch(()=>null);throw e;}
}
