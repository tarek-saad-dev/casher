/** Browser contract for the existing staff wallet's explicit disposable mode.
 * No local balance updates or mutation endpoint. All pricing is rechecked by POS. */
export type UnifiedPosVoucher={voucherId:number;discountBps:number;source:'PROGRAM'|'LEGACY';redemptionEnabled:boolean};
export type UnifiedPosWallet={coins:number|null;promoCreditMinor:number;creditCheckoutAvailable:boolean;vouchers:UnifiedPosVoucher[]};
const bounded=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
export function parseUnifiedPosWallet(raw:unknown,clientId:number,readOnly=false,stagingPilot=false):UnifiedPosWallet{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('INVALID_WALLET');
 const w=raw as Record<string,unknown>;
 const creditPilot=stagingPilot&&w.stagingCreditSpendPilot===true;
 if(Object.prototype.hasOwnProperty.call(w,'stagingCreditSpendPilot')&&!creditPilot)throw Error('INVALID_WALLET');
 const admitted=stagingPilot?!readOnly&&w.stagingVoucherPilot===true&&!Object.prototype.hasOwnProperty.call(w,'disposableCheckout'):
  w.disposableCheckout===!readOnly&&!Object.prototype.hasOwnProperty.call(w,'stagingVoucherPilot');
 if(w.ok!==true||w.previewOnly!==true||!admitted||w.financiallyEnabled!==false||w.clientId!==clientId||
  typeof w.creditCheckoutAvailable!=='boolean'||(readOnly&&w.creditCheckoutAvailable!==false)||(stagingPilot&&w.creditCheckoutAvailable!==creditPilot)||!bounded(w.promoCreditMinor,0,Number.MAX_SAFE_INTEGER)||
  !bounded(w.creditEarnedMinor,0,Number.MAX_SAFE_INTEGER)||!bounded(w.creditSpentMinor,0,Number.MAX_SAFE_INTEGER)||
  w.creditEarnedMinor-w.creditSpentMinor!==w.promoCreditMinor||
  !(w.coins===null||(typeof w.coins==='number'&&bounded(Math.round(w.coins*100),0,9999999999)&&Math.round(w.coins*100)/100===w.coins))||
  !Array.isArray(w.vouchers)||w.vouchers.length>100)throw Error('INVALID_WALLET');
 const seen=new Set<number>();
 const vouchers=w.vouchers.map((raw:unknown):UnifiedPosVoucher=>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('INVALID_VOUCHER');
  const v=raw as Record<string,unknown>;
  if(!bounded(v.voucherId,1,Number.MAX_SAFE_INTEGER)||seen.has(v.voucherId)||!bounded(v.discountBps,1,9999)||
   (v.source!=='PROGRAM'&&v.source!=='LEGACY')||(v.source==='LEGACY'&&v.discountBps!==2000)||typeof v.redemptionEnabled!=='boolean'||((readOnly||(stagingPilot&&v.source==='LEGACY'))&&v.redemptionEnabled!==false))throw Error('INVALID_VOUCHER');
  seen.add(v.voucherId);return {voucherId:v.voucherId,discountBps:v.discountBps,source:v.source,redemptionEnabled:v.redemptionEnabled};
 });
 return {coins:w.coins as number|null,promoCreditMinor:w.promoCreditMinor,creditCheckoutAvailable:w.creditCheckoutAvailable,vouchers};
}
export function parseCreditInputMinor(raw:string):number|null{
 if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(raw))return null;
 const n=Math.round(Number(raw)*100);return bounded(n,1,1000000000)?n:null;
}
