import { getMonthDateRange } from '@/lib/reportMonthUtils';

export type CarryoverInput = {
  sourceMonth: string; destinationMonth: string; sourceBalance: number;
  destinationBalance: number; amount: number;
};
export type CarryoverPreview = ReturnType<typeof planEmployeeMonthCarryover>;

const monthPattern=/^(20[2-9]\d|2100)-(0[1-9]|1[0-2])$/;
function cents(n:number) {
  if (!Number.isFinite(n) || Math.abs(n)>9999999999.99) throw new Error('مبلغ غير صالح');
  const value=Math.round(n*100);
  if (Math.abs(n*100-value)>0.0001) throw new Error('المبلغ يجب ألا يتجاوز منزلتين عشريتين');
  return value;
}
export function nextCarryoverMonth(month:string) {
  if (!monthPattern.test(month)) throw new Error('شهر غير صالح');
  const [y,m]=month.split('-').map(Number);
  return m===12 ? (y+1)+'-01' : y+'-'+String(m+1).padStart(2,'0');
}
export function planEmployeeMonthCarryover(input:CarryoverInput) {
  const {sourceMonth,destinationMonth}=input;
  if (!monthPattern.test(sourceMonth)||!monthPattern.test(destinationMonth)||destinationMonth<=sourceMonth) {
    throw new Error('اختر شهر وجهة بعد شهر المصدر');
  }
  const source=cents(input.sourceBalance),destination=cents(input.destinationBalance),amount=cents(input.amount);
  if(source<=0 || amount<=0 || amount>source) throw new Error('مبلغ الترحيل يجب أن يكون أكبر من صفر ولا يتجاوز الرصيد المستحق في المصدر');
  const [y,m]=sourceMonth.split('-').map(Number);
  return {
    sourceMonth,destinationMonth,amount:amount/100,
    sourceDate:getMonthDateRange(y,m).endDate,destinationDate:destinationMonth+'-01',
    sourceBefore:source/100,sourceAfter:(source-amount)/100,
    destinationBefore:destination/100,destinationAfter:(destination+amount)/100,
    totalBefore:(source+destination)/100,totalAfter:(source+destination)/100,
  };
}

/** Shared display classification, independent of salary/bonus and actual cash. */
export const MONTH_CARRYOVER_REF_PREFIX='MonthCarryover:';
export function isEmployeeMonthCarryover(entry:{entryReason:string;refType:string|null}):boolean {
  return entry.entryReason==='settlement' && Boolean(entry.refType?.startsWith(MONTH_CARRYOVER_REF_PREFIX));
}
